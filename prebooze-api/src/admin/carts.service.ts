import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { WhatsappService } from '../notifications/whatsapp';
import { EmailService } from '../notifications/email';
import { toCitySlug } from '../common/city-slug';
import { CatalogService } from '../catalog/catalog.service';
import { notifyEventOwner } from '../common/notify-event-owner';
import { OrgNotificationsService } from '../notifications/org-notifications';
import { GuestNotificationsService } from '../notifications/guest-notifications';
import { TEST_PHONE_NUMBERS } from '../common/test-phone-numbers';

const HOLD_TTL_MS = 8 * 60 * 1000; // matches HoldsService/OrganizerService — a cart still `active` past this is abandoned

// Same formula as CatalogService.isEventOver — a cart for an event that's
// already finished isn't a recoverable abandonment, there's nothing left
// to nudge the guest back to book.
const isEventOver = CatalogService.isEventOver;

@Injectable()
export class CartsService {
  private readonly log = new Logger('Carts');

  constructor(
    private prisma: PrismaService,
    private wa: WhatsappService,
    private email: EmailService,
    private orgNotifications: OrgNotificationsService,
    private guestNotifications: GuestNotificationsService,
  ) {}

  /** Platform-wide, across every organizer — distinct from
   * OrganizerService.remindCart(), which is scoped to one organizer's own
   * events. Admin oversight, same "closes the loop" reasoning as the rest
   * of this mega-domain. */
  /** `past` splits the same underlying list into two tabs on the admin
   * side — a cart for an event that's already happened isn't actionable
   * the way a current one is (nothing left to nudge the guest back to),
   * but it's still worth being able to look at rather than only ever
   * hard-deleting it from view. */
  async list(eventId?: string, past = false) {
    // Fetched unfiltered by status (unlike below) so the dedupe can see a
    // later 'completed' attempt and correctly drop an earlier stale 'active'
    // one for the same user+event — a guest who retried and paid the second
    // time must not still show as abandoned just because their first hold
    // never got its own status flipped (same fix as OrganizerService.carts,
    // which this admin view never had — a guest showed up in both Bookings
    // and Abandoned carts here because of the gap).
    const rows = await this.prisma.cart.findMany({
      where: { user: { phone: { notIn: TEST_PHONE_NUMBERS } }, ...(eventId ? { eventId } : {}) },
      include: {
        user: { select: { name: true, phone: true } },
        event: { select: { title: true, date: true, durationHrs: true, seriesEndDate: true, privateCity: true, venue: { select: { city: true } } } },
        callLogs: { orderBy: { calledAt: 'desc' }, include: { staff: { select: { id: true, name: true } } } },
      },
      orderBy: { createdAt: 'desc' },
    });
    const seen = new Set<string>();
    const carts: typeof rows = [];
    for (const c of rows) {
      const key = `${c.userId}:${c.eventId}`;
      if (seen.has(key)) continue; // only the latest attempt per user+event counts
      seen.add(key);
      if (c.status === 'active') carts.push(c);
    }
    const visible = carts.filter((c) => isEventOver(c.event) === past);

    // Who logged each follow-up (2026-12-29) — followUpByEmail only stores
    // the email (Staff.email is unique, stable identity), name is resolved
    // here in one batched lookup rather than denormalized onto Cart, so a
    // staffer's display name changing is reflected immediately everywhere
    // this is shown instead of being frozen at log time.
    const emails = [...new Set(visible.map((c) => c.followUpByEmail).filter((e): e is string => !!e))];
    const staffByEmail = emails.length
      ? new Map((await this.prisma.staff.findMany({ where: { email: { in: emails } }, select: { email: true, name: true } })).map((s) => [s.email, s.name]))
      : new Map<string, string>();

    return visible.map((c) => ({
      id: c.id,
      guest: c.user.name || c.user.phone,
      phone: c.user.phone,
      eventId: c.eventId,
      eventTitle: c.event.title,
      city: c.event.venue?.city ?? c.event.privateCity ?? null,
      qtyMap: c.qtyMap,
      amount: c.total,
      reminded: !!c.remindedAt,
      contacted: !!c.contactedAt,
      followUpAt: c.contactedAt,
      followUpOutcome: c.followUpOutcome,
      followUpNote: c.followUpNote,
      followUpByEmail: c.followUpByEmail,
      followUpByName: c.followUpByEmail ? (staffByEmail.get(c.followUpByEmail) ?? c.followUpByEmail) : null,
      nextFollowUpAt: c.nextFollowUpAt,
      createdAt: c.createdAt,
      callLogs: c.callLogs,
    }));
  }

  /** Recovery KPIs — "recovered" means the cart's hold converted into a real
   * booking (BookingsService.create flips status to 'completed'); there's
   * no separate "abandoned" status, every non-completed cart is still live. */
  async stats() {
    // Same latest-attempt-per-user+event dedupe as list() — otherwise a
    // guest's stale first (unconverted) attempt inflates openCount/drags
    // down the recovery rate even though their later attempt completed.
    const rows = await this.prisma.cart.findMany({
      where: { user: { phone: { notIn: TEST_PHONE_NUMBERS } } },
      select: { userId: true, eventId: true, status: true, total: true, createdAt: true, event: { select: { date: true, durationHrs: true, seriesEndDate: true } } },
      orderBy: { createdAt: 'desc' },
    });
    const seen = new Set<string>();
    const latest: typeof rows = [];
    for (const c of rows) {
      const key = `${c.userId}:${c.eventId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      latest.push(c);
    }
    const open = latest.filter((c) => c.status === 'active' && !isEventOver(c.event));
    const completed = latest.filter((c) => c.status === 'completed');
    const recoverable = open.reduce((a, c) => a + c.total, 0);
    const recoveredValue = completed.reduce((a, c) => a + c.total, 0);
    const totalSeen = open.length + completed.length;
    return {
      openCount: open.length,
      recoverable,
      recoveredCount: completed.length,
      recoveredValue,
      recoveryRate: totalSeen ? Math.round((completed.length / totalSeen) * 100) : 0,
    };
  }

  async remind(id: string) {
    const cart = await this.prisma.cart.findUnique({ where: { id }, include: { user: true, event: { include: { venue: true } } } });
    if (!cart) throw new NotFoundException('Cart not found');
    await this.prisma.cart.update({ where: { id }, data: { remindedAt: new Date() } });
    const city = cart.event.venue?.city ?? cart.event.privateCity;
    const eventUrl = `${process.env.WEB_APP_URL ?? ''}${city ? `/${toCitySlug(city)}` : ''}/events/${cart.event.slug}`;
    // remindedAt above is set unconditionally (never re-nudge the same cart
    // even if this send fails) — that means a failure here is otherwise
    // invisible with no way to retry, so it's worth a clear log line rather
    // than the silent .catch(() => {}) this used to be.
    await this.wa
      .send(cart.user.phone, 'cart_reminder', [cart.user.name || 'there', cart.event.title, eventUrl])
      .catch((err) => this.log.warn(`Cart reminder WhatsApp to cart ${id} failed: ${(err as Error).message}`));
    await this.email.sendTemplate(cart.user.email, 'cart_reminder', {
      name: cart.user.name, eventTitle: cart.event.title, eventUrl,
    }).catch((err) => this.log.warn(`Cart reminder email to cart ${id} failed: ${(err as Error).message}`));
    // Real gap: this was WhatsApp+email only, never a push, even though
    // the guest has the app installed and already granted push permission
    // at this exact funnel stage (the single highest-leverage recovery
    // point — see this method's own callers' doc comments). Same
    // GuestNotificationsService every other guest-facing trigger goes
    // through, covers both the automated and manual (admin/organizer
    // "resend reminder") call paths since both share this method.
    await this.guestNotifications
      .notify(cart.userId, 'ticket', `You left "${cart.event.title}" in your cart — grab your ticket before it sells out`, cart.event.slug)
      .catch((err) => this.log.warn(`Cart reminder push to cart ${id} failed: ${(err as Error).message}`));
    return { ok: true };
  }

  async bulkRemind(ids: string[]) {
    let count = 0;
    for (const id of ids) {
      await this.remind(id).catch(() => {});
      count++;
    }
    return { ok: true, count };
  }

  /** Admin-only manual removal — a stale/test cart that shouldn't be sitting
   * in the recovery list (its Redis hold has either already expired or is
   * irrelevant once the Cart row itself is gone; nothing else references
   * Cart by FK, so this is a plain row delete, never a status flip). Never
   * touches a 'completed' cart — that's a real booking's record, not an
   * abandoned one, and must never disappear from here. */
  async remove(id: string) {
    const cart = await this.prisma.cart.findUnique({ where: { id } });
    if (!cart) throw new NotFoundException('Cart not found');
    if (cart.status === 'completed') throw new NotFoundException('This cart already converted to a real booking and cannot be removed here');
    await this.prisma.cart.delete({ where: { id } });
    return { ok: true };
  }

  /** Manual follow-up tracking — a staffer who actually called/messaged the
   * guest personally, distinct from remindedAt (the automated/one-click
   * WhatsApp+email nudge). `at` is the real date/time of the call that
   * already happened (lets a staffer log a call made earlier, not just
   * "now"); `nextAt` is a separate scheduled callback — when to try this
   * guest again, e.g. after a "no_answer" outcome. `outcome` is one of
   * no_answer/declined/will_book, or omitted for a plain contacted-with-
   * no-detail toggle. Passing contacted:false clears every field so a
   * mis-click/mis-log can be undone. */
  async setFollowUp(id: string, contacted: boolean, fields?: { at?: string; nextAt?: string | null; outcome?: string | null; note?: string }, staffEmail?: string, staffId?: string) {
    const cart = await this.prisma.cart.findUnique({ where: { id } });
    if (!cart) throw new NotFoundException('Cart not found');
    const updated = await this.prisma.cart.update({
      where: { id },
      data: contacted
        ? {
            contactedAt: fields?.at ? new Date(fields.at) : (cart.contactedAt ?? new Date()),
            followUpOutcome: fields?.outcome !== undefined ? fields.outcome : cart.followUpOutcome,
            followUpNote: fields?.note !== undefined ? fields.note : cart.followUpNote,
            nextFollowUpAt: fields?.nextAt !== undefined ? (fields.nextAt ? new Date(fields.nextAt) : null) : cart.nextFollowUpAt,
            // Whoever is actually logging this edit right now, always —
            // even when only editing an existing log's outcome/note, so
            // the attribution always reflects who touched it last.
            followUpByEmail: staffEmail ?? cart.followUpByEmail,
          }
        : { contactedAt: null, followUpOutcome: null, followUpNote: null, nextFollowUpAt: null, followUpByEmail: null },
    });
    // Full call history (2026-12-29, Saket's "I want to know how many
    // times the cart got called, to reduce redundant calls" ask) — this
    // page used to overwrite one followUpOutcome/followUpNote in place per
    // cart, so there was never a way to tell 1 call from 5. Writes a real
    // CallLog row per logged call, same table/shape the Sales Calling
    // queues already use (and already render a full history view for) —
    // only on an actual contacted:true submission, never on the
    // contacted:false "clear" path, which isn't a call, it's an undo.
    if (contacted && staffId) {
      await this.prisma.callLog.create({
        data: { staffId, cartId: id, outcome: fields?.outcome || 'contacted', note: fields?.note || null },
      });
    }
    return updated;
  }

  async bulkRemove(ids: string[]) {
    let count = 0;
    for (const id of ids) {
      await this.remove(id).catch(() => {});
      count++;
    }
    return { ok: true, count };
  }

  /** Automated counterpart to remind()/bulkRemind() above — those are
   * human-triggered (an admin or organizer clicking a button); this is the
   * platform proactively recovering a guest who verified OTP, held a
   * ticket, and then just never finished — the single biggest drop-off
   * point in the whole booking funnel. Only fires once the hold has
   * actually expired (never nudges someone mid-checkout) and only once per
   * cart (remindedAt gate, same as the manual paths — a guest who already
   * got a manual reminder isn't double-nudged). Driven by CronService. */
  async sendAutoNudges() {
    const cutoff = new Date(Date.now() - HOLD_TTL_MS);
    const rawCandidates = await this.prisma.cart.findMany({
      where: { status: 'active', remindedAt: null, createdAt: { lt: cutoff }, user: { phone: { notIn: TEST_PHONE_NUMBERS } } },
      select: {
        id: true, userId: true, eventId: true, createdAt: true, bookingPayload: true,
        event: { select: { date: true, durationHrs: true, seriesEndDate: true, title: true, organizerId: true, hostedByVenue: true, venueId: true } },
        user: { select: { name: true } },
      },
    });
    // An organizer-initiated offline payment-link cart (BookingsService.
    // createOfflineBookingPaymentLink) skips this generic "you left
    // something in your cart, come browse the event again" nudge — that
    // messaging is actively confusing for a guest who was individually
    // texted a direct payment link by the organizer, not someone who
    // abandoned a normal self-checkout. They already have the real link;
    // re-sending it (not this) is BookingsService.resendOfflineBookingConfirmation,
    // organizer-triggered from Booking detail.
    const candidates = rawCandidates.filter((c) => !(c.bookingPayload as { isOfflineOrgBooking?: boolean } | null)?.isOfflineOrgBooking);
    // A candidate can be a stale first attempt that a later hold for the
    // same user+event superseded — including one that already converted to
    // a real booking. Without this check a guest who already paid could get
    // (and, confirmed, did get) a "you forgot your cart" nudge for a cart
    // they'd already completed via a second attempt.
    const superseded = candidates.length
      ? new Set(
          (
            await this.prisma.cart.findMany({
              where: { OR: candidates.map((c) => ({ userId: c.userId, eventId: c.eventId, createdAt: { gt: c.createdAt } })) },
              select: { userId: true, eventId: true },
            })
          ).map((c) => `${c.userId}:${c.eventId}`),
        )
      : new Set<string>();
    // No point nudging a guest back to book an event that's already over.
    const carts = candidates.filter((c) => !superseded.has(`${c.userId}:${c.eventId}`) && !isEventOver(c.event));
    for (const c of carts) {
      await this.remind(c.id).catch((err) => this.log.warn(`Auto-nudge for cart ${c.id} failed: ${(err as Error).message}`));
      // Real gap (2026-09-24) — organizer feedback that abandoned-cart
      // notifications never reached them at all (in-app or push). Only
      // the automated path notifies, not remind()/bulkRemind() — those are
      // the organizer's own manual "send reminder" click, telling them
      // about their own action would be redundant.
      const owner = await notifyEventOwner(this.prisma, c.event);
      if (owner) {
        await this.orgNotifications
          .notify(owner.userId, 'cart', `${c.user.name || 'A guest'} left ${c.event.title} in their cart`, `/abandoned-carts/${encodeURIComponent(c.id)}`)
          .catch(() => {});
      }
    }
    return { sent: carts.length };
  }
}
