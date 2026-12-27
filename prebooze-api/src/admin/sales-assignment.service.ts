import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { TEST_PHONE_NUMBERS } from '../common/test-phone-numbers';
import { NotificationsService } from './notifications.service';
import { WhatsappService } from '../notifications/whatsapp';
import { toCitySlug } from '../common/city-slug';

/**
 * Core rotation/attribution logic for the sales-calling program — shared by
 * the abandoned-cart queue, the general customer queue, the launch-time
 * backlog split, and the pause/remove redistribution flow. One
 * implementation so "who's next" can never drift between call sites the
 * way duplicated logic tends to (same lesson as common/notify-event-owner.ts
 * and lib/events.ts's isEventOver).
 */
@Injectable()
export class SalesAssignmentService {
  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
    private wa: WhatsappService,
  ) {}

  /** Every active Sales Person covering `city` AND taking `queueType`
   * calls, sorted by id for a deterministic rotation order — not insertion
   * order, which could change if a row gets re-created, and not name (two
   * interns could share one).
   *
   * roleName: 'Sales Person' only — a Sales Manager assigns/oversees the
   * queue, they don't take calls themselves, even if salesCities/
   * salesActive happen to be set on their row too (e.g. for the roster
   * page's own city-coverage display).
   *
   * salesQueues filters to just the carts queue, just the customers queue,
   * or both — a Sales Manager may want someone dedicated to only one side
   * rather than every active person rotating into both (Saket's ask,
   * 2026-12-27).
   *
   * Matched case-insensitively — Staff.salesCities is free-typed on the
   * Roster page (SalesRoster's addCity), with nothing normalizing casing
   * before it's saved. A Sales Manager typing "nagpur" instead of
   * "Nagpur" silently zeroed out that intern's rotation eligibility
   * forever (Prisma's array `has` filter is exact-match) — no error,
   * just nothing ever landed in her queue. Real case caught 2026-12-27.
   * updateSalesStaff below now also normalizes on write, but matching
   * case-insensitively here means a city typed before that fix (or any
   * other future write path) doesn't silently break the same way again.
   *
   * excludeStaffId lets a manual on-demand rebalance (see
   * redistributeStaffBacklog) force items away from one specific person
   * even while they're still active — otherwise rotation could just hand
   * the item straight back to them. */
  async eligibleStaffForCity(city: string, queueType: 'cart' | 'customer', excludeStaffId?: string) {
    const candidates = await this.prisma.staff.findMany({
      where: { salesActive: true, roleName: 'Sales Person' },
      select: { id: true, salesCities: true, salesQueues: true },
      orderBy: { id: 'asc' },
    });
    const target = city.trim().toLowerCase();
    return candidates.filter(
      (s) => s.id !== excludeStaffId && s.salesQueues.includes(queueType) && s.salesCities.some((c) => c.trim().toLowerCase() === target),
    );
  }

  /** Returns the next Staff id to assign in `city`'s `queueType` rotation,
   * and durably advances the cursor to it — or null if nobody currently
   * covers that city. Storing lastAssignedStaffId (not a numeric index)
   * means adding/removing/pausing an intern never desyncs the pointer: the
   * next pick is always just "whoever comes right after the last id we
   * actually used", recomputed against today's real eligible list. */
  async nextInRotation(city: string, queueType: 'cart' | 'customer', excludeStaffId?: string): Promise<string | null> {
    const eligible = await this.eligibleStaffForCity(city, queueType, excludeStaffId);
    if (eligible.length === 0) return null;

    const cursor = await this.prisma.cityRotationCursor.findUnique({ where: { city_queueType: { city, queueType } } });
    const lastIdx = cursor?.lastAssignedStaffId ? eligible.findIndex((s) => s.id === cursor.lastAssignedStaffId) : -1;
    // lastIdx === -1 covers both "never assigned yet" and "the last person
    // we picked is no longer eligible" (paused/removed/dropped this city)
    // — either way, start over from the top of today's list rather than
    // erroring or skipping someone.
    const next = eligible[(lastIdx + 1) % eligible.length].id;

    await this.prisma.cityRotationCursor.upsert({
      where: { city_queueType: { city, queueType } },
      create: { city, queueType, lastAssignedStaffId: next },
      update: { lastAssignedStaffId: next },
    });
    return next;
  }

  /** The single entry point for "this user needs a sales owner" — used by
   * both queue triggers and the launch backlog split. No-ops (returns the
   * existing value) if the user is already attributed, which is what makes
   * the sticky/first-touch rule actually stick: calling this repeatedly for
   * the same user is always safe. */
  async bindUserIfUnattributed(userId: string, city: string | null): Promise<string | null> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { salesAttributedToId: true, city: true, salesExcluded: true } });
    if (!user) return null;
    // A guest who books directly through Prebooze's own channels — never
    // queued, never assigned, regardless of city/rotation (Saket's ask,
    // 2026-12-22). Checked here, the one real choke point every
    // assignment path (cart, customer queue, future link-click) already
    // goes through, rather than a separate guard per call site.
    if (user.salesExcluded) return null;
    if (user.salesAttributedToId) return user.salesAttributedToId;
    const resolvedCity = (city ?? user.city)?.trim();
    if (!resolvedCity) return null;
    const staffId = await this.nextInRotation(resolvedCity, 'customer');
    if (!staffId) return null;
    await this.prisma.user.update({ where: { id: userId }, data: { salesAttributedToId: staffId } });
    return staffId;
  }

  /** Explicit link-click bind — same no-op-if-already-set rule as
   * bindUserIfUnattributed, just assigning a SPECIFIC staff id (the one
   * whose link was clicked) instead of picking one via rotation. This is
   * the "first person who ever reached them keeps the customer" rule: a
   * second link click, from anyone, is always a no-op once this has run
   * once for a user. */
  async bindUserToStaff(userId: string, staffId: string): Promise<void> {
    await this.prisma.user.updateMany({ where: { id: userId, salesAttributedToId: null }, data: { salesAttributedToId: staffId } });
  }

  /** Assigns a specific abandoned cart — reuses the cart's user's existing
   * attribution if they already have one (an already-claimed customer's
   * cart never re-enters rotation independently), otherwise rotates a
   * fresh assignment for the cart's city and binds the user to that same
   * person at the same time (so their NEXT cart, or an eventual direct
   * booking, carries the same attribution too). */
  async assignCart(cartId: string): Promise<string | null> {
    const cart = await this.prisma.cart.findUnique({
      where: { id: cartId },
      select: { assignedToId: true, userId: true, user: { select: { city: true, salesAttributedToId: true } } },
    });
    if (!cart || cart.assignedToId) return cart?.assignedToId ?? null;

    let staffId = cart.user.salesAttributedToId;
    if (!staffId) {
      // Same no-city fallback as queueUnassignedCustomers — a guest with no
      // city on file was otherwise invisible to cart assignment too.
      staffId = await this.bindUserIfUnattributed(cart.userId, cart.user.city?.trim() || (await this.noCityFallbackCity()));
    }
    if (!staffId) return null;
    await this.prisma.cart.update({ where: { id: cartId }, data: { assignedToId: staffId } });
    return staffId;
  }

  /** Redistributes everything still open and assigned to `staffId` — called
   * when a Sales Person is paused or removed. "Still open" means not yet
   * at a terminal outcome: a cart with no followUpOutcome yet, or a
   * CustomerOutreach not already Converted/Not interested/Unreachable.
   * Each item is re-rotated independently (by its own city), so a paused
   * intern's backlog spreads across however many people are left covering
   * each of those cities, not dumped on a single successor.
   *
   * Also the manual "split backlog now" action a Sales Manager can trigger
   * on-demand from the Roster page (Saket's ask, 2026-12-27) — not just an
   * automatic side effect of pausing someone. That path calls this with
   * `staffId` still fully active, so every rotation pick here explicitly
   * excludes `staffId` itself — otherwise an active person's own backlog
   * could just rotate straight back to them instead of actually moving to
   * whoever else now covers that city (e.g. a newly added intern). */
  async redistributeStaffBacklog(staffId: string): Promise<{ carts: number; customers: number }> {
    const openCarts = await this.prisma.cart.findMany({
      where: { assignedToId: staffId, followUpOutcome: null },
      select: { id: true, userId: true, user: { select: { city: true } } },
    });
    let cartsMoved = 0;
    for (const cart of openCarts) {
      const city = cart.user.city?.trim();
      if (!city) continue;
      const next = await this.nextInRotation(city, 'cart', staffId);
      if (!next) continue;
      await this.prisma.cart.update({ where: { id: cart.id }, data: { assignedToId: next } });
      // The user's own sticky attribution moves with the cart too — a
      // paused intern's claimed customers really do become someone else's,
      // unlike the normal "first touch wins forever" rule, since this is
      // the one deliberate exception the user asked for (auto-redistribute
      // on pause/removal).
      await this.prisma.user.updateMany({ where: { id: cart.userId }, data: { salesAttributedToId: next } });
      cartsMoved++;
    }

    const openCustomers = await this.prisma.customerOutreach.findMany({
      where: { assignedToId: staffId, status: { notIn: ['Converted', 'Not interested', 'Unreachable'] } },
      select: { id: true, userId: true, city: true },
    });
    let customersMoved = 0;
    for (const row of openCustomers) {
      const city = row.city?.trim();
      if (!city) continue;
      const next = await this.nextInRotation(city, 'customer', staffId);
      if (!next) continue;
      await this.prisma.customerOutreach.update({ where: { id: row.id }, data: { assignedToId: next } });
      await this.prisma.user.updateMany({ where: { id: row.userId }, data: { salesAttributedToId: next } });
      customersMoved++;
    }

    return { carts: cartsMoved, customers: customersMoved };
  }

  /** A real even split of EVERY open item currently held by anyone
   * eligible for a city's queue — not just moving one person's backlog
   * away (redistributeStaffBacklog above), but pooling everything already
   * assigned across that whole eligible group and re-dealing it evenly,
   * including whoever already held a share of it (Saket's ask,
   * 2026-12-27: "if we have 90 customers [and] 3 [people], all 3 get 30",
   * confirmed to cover "old AND new data" together — not a city-string
   * filter, since Cart.user.city/CustomerOutreach.city are both too messy
   * in practice (free text, many blank/null, casing/typo variants) to
   * trust for picking WHICH rows belong to this city. Instead: whoever is
   * currently assigned to one of the people eligible for (city, queueType)
   * is, by definition, that city's pool — trusting the assignment that
   * already happened rather than re-deriving it from unreliable text.
   * Existing "first touch" attribution still moves with the item, same as
   * every other reassignment path here — this is a deliberate, one-off
   * Manager action, not a change to the ongoing rotation rule. Round-
   * robins in createdAt order so the split is as even as integer division
   * allows (every eligible person gets floor or ceil of the total, never
   * a lopsided split from reassigning in id/random order). */
  async rebalanceCityQueue(city: string, queueType: 'cart' | 'customer'): Promise<{ moved: number; perStaff: Record<string, number> }> {
    const eligible = await this.eligibleStaffForCity(city, queueType);
    if (eligible.length === 0) return { moved: 0, perStaff: {} };
    const ids = eligible.map((s) => s.id);
    const perStaff: Record<string, number> = Object.fromEntries(ids.map((id) => [id, 0]));

    if (queueType === 'cart') {
      const openCarts = await this.prisma.cart.findMany({
        where: { followUpOutcome: null, assignedToId: { in: ids } },
        select: { id: true, userId: true },
        orderBy: { createdAt: 'asc' },
      });
      let moved = 0;
      for (let i = 0; i < openCarts.length; i++) {
        const cart = openCarts[i];
        const next = ids[i % ids.length];
        await this.prisma.cart.update({ where: { id: cart.id }, data: { assignedToId: next } });
        await this.prisma.user.updateMany({ where: { id: cart.userId }, data: { salesAttributedToId: next } });
        perStaff[next]++;
        moved++;
      }
      return { moved, perStaff };
    }

    const openCustomers = await this.prisma.customerOutreach.findMany({
      where: { status: { notIn: ['Converted', 'Not interested', 'Unreachable'] }, assignedToId: { in: ids } },
      select: { id: true, userId: true },
      orderBy: { createdAt: 'asc' },
    });
    let moved = 0;
    for (let i = 0; i < openCustomers.length; i++) {
      const row = openCustomers[i];
      const next = ids[i % ids.length];
      await this.prisma.customerOutreach.update({ where: { id: row.id }, data: { assignedToId: next } });
      await this.prisma.user.updateMany({ where: { id: row.userId }, data: { salesAttributedToId: next } });
      perStaff[next]++;
      moved++;
    }
    return { moved, perStaff };
  }

  /** Cron entry point — same "abandoned" definition CartsService.
   * sendAutoNudges already uses (past the hold TTL, still active), minus
   * its nudge-specific dedup/supersede logic, since assignment is a
   * one-time stamp rather than a repeating reminder: a cart only ever
   * needs this once, so there's no "already assigned" window to chase the
   * way the nudge has to chase remindedAt. */
  async assignUnassignedAbandonedCarts(): Promise<number> {
    const HOLD_TTL_MS = 8 * 60 * 1000;
    const cutoff = new Date(Date.now() - HOLD_TTL_MS);
    const carts = await this.prisma.cart.findMany({
      where: { status: 'active', assignedToId: null, createdAt: { lt: cutoff }, user: { phone: { notIn: TEST_PHONE_NUMBERS } } },
      select: { id: true, bookingPayload: true },
    });
    // An organizer-initiated offline payment-link cart isn't a real
    // self-checkout abandonment at all — the organizer is already chasing
    // that sale directly — same exclusion CartsService.sendAutoNudges
    // already applies to its own nudge, for the same reason.
    const real = carts.filter((c) => !(c.bookingPayload as { isOfflineOrgBooking?: boolean } | null)?.isOfflineOrgBooking);
    let n = 0;
    for (const c of real) {
      if (await this.assignCart(c.id)) n++;
    }
    return n;
  }

  /** Cron entry point for the general customer queue — any existing,
   * city-having guest who isn't attributed yet (never clicked a sales
   * link, never had a cart assigned) gets a CustomerOutreach row created
   * and rotated into someone's queue. Skips anyone already attributed,
   * including by a path that never touched CustomerOutreach at all (e.g. a
   * link click) — CustomerOutreach existing is itself the "already queued"
   * marker, checked via the relation being absent. */
  // A guest with no city on file used to be permanently invisible to the
  // whole rotation (bindUserIfUnattributed has nothing to key rotation off
  // without one) — real gap caught 2026-12-22. Routed to this one fallback
  // city, now a real Settings field (PlatformSettings.salesNoCityFallbackCity,
  // default "Nagpur") rather than hardcoded, since Saket will want to point
  // it elsewhere once more than one city has real coverage.
  private async noCityFallbackCity(): Promise<string> {
    const settings = await this.prisma.platformSettings.findUnique({ where: { id: 'main' } });
    return settings?.salesNoCityFallbackCity ?? 'Nagpur';
  }

  async queueUnassignedCustomers(): Promise<number> {
    const users = await this.prisma.user.findMany({
      where: { salesAttributedToId: null, customerOutreach: null, deletedAt: null, phone: { notIn: TEST_PHONE_NUMBERS } },
      select: { id: true, city: true },
      take: 500, // one bite at a time — plenty for a periodic tick, avoids a huge single transaction on first run
    });
    const fallback = await this.noCityFallbackCity();
    let n = 0;
    for (const u of users) {
      const resolvedCity = u.city?.trim() || fallback;
      const staffId = await this.bindUserIfUnattributed(u.id, resolvedCity);
      if (!staffId) continue;
      // The REAL (possibly blank) city is what gets stored on the row —
      // the fallback above only decides whose rotation picks them up, it's
      // never written over the guest's actual profile data.
      await this.prisma.customerOutreach.create({ data: { userId: u.id, city: u.city || null, assignedToId: staffId } });
      n++;
    }
    return n;
  }

  /** Cron entry point — any cart/customer with a due callback
   * (nextFollowUpAt in the past) that hasn't been reminded for THIS
   * callback yet gets a personal notification pushed to whoever it's
   * assigned to. reminderSentAt is what makes this idempotent across
   * ticks — cleared back to null every time a fresh callback is set (see
   * SalesCallingService.logCartCall/logCustomerCall), so a changed
   * callback always gets its own reminder rather than silently reusing a
   * stale flag. */
  async sendDueCallbackReminders(): Promise<number> {
    const now = new Date();
    let n = 0;

    const dueCarts = await this.prisma.cart.findMany({
      where: { nextFollowUpAt: { lte: now }, reminderSentAt: null, assignedToId: { not: null } },
      select: {
        id: true, assignedToId: true,
        user: { select: { name: true, phone: true } },
        event: { select: { title: true, slug: true, venue: { select: { city: true } }, privateCity: true } },
      },
    });
    for (const c of dueCarts) {
      await this.notifications.notifyStaff(c.assignedToId!, '📞', `Callback due now — ${c.user.name || 'a guest'} (abandoned cart)`, '/sales-calling/carts');
      // Real guest-facing WhatsApp — same 'cart_reminder' campaign/message
      // the automated abandoned-cart nudge already sends (CartsService.
      // remind), just re-triggered at the sales callback time too, to the
      // GUEST, not the Sales Person — a staff-facing send here was a real
      // mistake caught by Saket 2026-12-22, this is the corrected version.
      const city = c.event.venue?.city ?? c.event.privateCity;
      const eventUrl = `${process.env.WEB_APP_URL ?? ''}${city ? `/${toCitySlug(city)}` : ''}/events/${c.event.slug}`;
      await this.wa.send(c.user.phone, 'cart_reminder', [c.user.name || 'there', c.event.title, eventUrl]).catch(() => {});
      await this.prisma.cart.update({ where: { id: c.id }, data: { reminderSentAt: now } });
      n++;
    }

    const dueCustomers = await this.prisma.customerOutreach.findMany({
      where: { nextFollowUpAt: { lte: now }, reminderSentAt: null, assignedToId: { not: null } },
      select: { id: true, assignedToId: true, user: { select: { name: true } } },
    });
    for (const c of dueCustomers) {
      // No real, approved guest-facing WhatsApp template exists yet for a
      // generic (non-cart) callback nudge — Saket's explicit call,
      // 2026-12-22: skip WhatsApp here for now rather than guess a
      // campaign name that would fail silently on AiSensy's side. Staff
      // still gets their own in-app reminder below.
      await this.notifications.notifyStaff(c.assignedToId!, '📞', `Callback due now — ${c.user.name || 'a customer'}`, '/sales-calling/customers');
      await this.prisma.customerOutreach.update({ where: { id: c.id }, data: { reminderSentAt: now } });
      n++;
    }

    return n;
  }
}
