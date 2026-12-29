import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { SalesAssignmentService } from './sales-assignment.service';
import { SalesIncentiveService } from './sales-incentive.service';
import { NotificationsService } from './notifications.service';

// One shared outcome vocabulary for BOTH queues (Saket's "merge the status
// of abandoned cart and customers" ask, 2026-12-22) — a call logged from
// either page now lands in the exact same status bucket, same tab labels,
// same colors. Carts previously had their own narrower 3-value set
// (no_answer/declined/will_book); that's gone from here, replaced by this.
// 'calling_done' added 2026-12-23 (Saket's ask) — distinct from no_answer:
// the call actually connected and something was discussed, but nothing
// specific enough yet to call Interested/Not interested. Still lands in
// Contacted, same as no_answer, but reported separately so "no answer" in
// a queue genuinely means nobody picked up, not "we talked and I didn't
// log a real outcome."
export const SALES_CALL_OUTCOMES = ['no_answer', 'calling_done', 'interested', 'not_interested', 'will_book', 'converted', 'unreachable'] as const;

const OUTCOME_TO_STATUS: Record<string, string> = {
  no_answer: 'Contacted',
  calling_done: 'Contacted',
  interested: 'Interested',
  will_book: 'Interested',
  not_interested: 'Not interested',
  unreachable: 'Unreachable',
  converted: 'Converted',
};

// Cart.followUpOutcome is a SEPARATE, older field the stand-alone
// "Abandoned carts" admin page (AbandonedCarts.tsx) reads — it used to have
// its own fixed 3-value vocabulary (no_answer/declined/will_book), which is
// why this used to down-map the merged vocabulary before writing here.
// Saket's ask (2026-12-29): make that page use the same full vocabulary as
// this one, so the two no longer need a lossy down-map between them — this
// is now the identity mapping, kept as its own named export (rather than
// writing `outcome` directly at the one call site) so it stays visible
// that both pages are deliberately sharing this exact vocabulary now, not
// coincidentally using the same strings.
const OUTCOME_TO_LEGACY_CART_OUTCOME: Record<string, string> = {
  no_answer: 'no_answer',
  calling_done: 'calling_done',
  unreachable: 'unreachable',
  not_interested: 'not_interested',
  will_book: 'will_book',
  interested: 'interested',
  converted: 'converted',
};

// Same formula as CatalogService.isEventOver / prebooze-admin's own
// isPastEvent — kept local rather than imported since this only needs the
// boolean, not the rest of either module's surface.
function isEventOver(event: { date: Date; durationHrs: number; seriesEndDate: Date | null }): boolean {
  if (event.seriesEndDate) return event.seriesEndDate.getTime() + 24 * 3600000 < Date.now();
  return event.date.getTime() + event.durationHrs * 3600000 < Date.now();
}

/**
 * The actual queue surfaces + call-logging for the sales-calling program.
 * Visibility is the caller's job (controller passes `staffId` only when the
 * requester is a scoped Sales Person — a Sales Manager/Owner passes
 * undefined to see everyone), same convention LeadsService.scopeFor already
 * established — kept here rather than re-deriving a second scoping scheme.
 */
@Injectable()
export class SalesCallingService {
  constructor(
    private prisma: PrismaService,
    private assignment: SalesAssignmentService,
    private incentive: SalesIncentiveService,
    private notifications: NotificationsService,
  ) {}

  /** Returns every assigned cart, each tagged with eventIsLive — the
   * actual "only live events" filter (Saket's ask, 2026-12-22) happens
   * client-side against this flag, not here, so the Event/Organizer filter
   * dropdowns can still offer past-event options (sorted live-first) even
   * though the main list itself only ever shows the live ones. */
  // A queue item sitting untouched this long, with no terminal outcome
  // yet, is stale — flagged (not auto-archived/deleted) so the manager can
  // see what's actually piling up without permanently losing it (Saket's
  // "worth a staleness indicator" ask, 2026-12-22).
  private static readonly STALE_DAYS = 14;
  private static readonly CART_TERMINAL = ['will_book', 'converted', 'not_interested', 'unreachable'].map((o) => OUTCOME_TO_LEGACY_CART_OUTCOME[o] ?? o);
  private static readonly CUSTOMER_TERMINAL = ['Converted', 'Not interested', 'Unreachable'];

  async listCarts(staffId?: string) {
    const rows = await this.prisma.cart.findMany({
      where: { assignedToId: { not: null }, ...(staffId ? { assignedToId: staffId } : {}) },
      include: {
        user: { select: { name: true, phone: true, city: true } },
        event: { select: { title: true, date: true, durationHrs: true, seriesEndDate: true, organizer: { select: { brandName: true } } } },
        assignedTo: { select: { id: true, name: true } },
        // staff: true (2026-12-29, Saket's "manager must see who called and
        // how many times each" ask) — every CallLog already carried
        // staffId, it just never came back to the UI, which only ever
        // showed "N calls so far — last: ..." with no per-call attribution.
        callLogs: { orderBy: { calledAt: 'desc' }, include: { staff: { select: { id: true, name: true } } } },
      },
      orderBy: { createdAt: 'desc' },
    });
    const staleCutoff = Date.now() - SalesCallingService.STALE_DAYS * 24 * 3600000;
    return rows.map((r) => ({
      ...r,
      eventIsLive: !isEventOver(r.event),
      isStale: !SalesCallingService.CART_TERMINAL.includes(r.followUpOutcome ?? '') && (r.contactedAt ?? r.createdAt).getTime() < staleCutoff,
    }));
  }

  async listCustomers(staffId?: string) {
    const rows = await this.prisma.customerOutreach.findMany({
      where: staffId ? { assignedToId: staffId } : undefined,
      include: {
        user: { select: { name: true, phone: true, city: true, gender: true, lastLoginAt: true, lastLoginPlatform: true } },
        assignedTo: { select: { id: true, name: true } },
        callLogs: { orderBy: { calledAt: 'desc' }, include: { staff: { select: { id: true, name: true } } } },
      },
      orderBy: { updatedAt: 'desc' },
    });
    const staleCutoff = Date.now() - SalesCallingService.STALE_DAYS * 24 * 3600000;
    return rows.map((r) => ({
      ...r,
      isStale: !SalesCallingService.CUSTOMER_TERMINAL.includes(r.status) && (r.lastCallAt ?? r.createdAt).getTime() < staleCutoff,
    }));
  }

  /** Only the assigned Sales Person or a Sales Manager/Owner (anyone NOT
   * scoped, signalled by callerStaffId being undefined) may log a call —
   * stops one intern logging calls into someone else's queue by hand-
   * editing a request. */
  private assertOwnsCart(cart: { assignedToId: string | null }, callerStaffId?: string) {
    if (callerStaffId && cart.assignedToId !== callerStaffId) throw new ForbiddenException('Not your cart');
  }
  private assertOwnsCustomer(row: { assignedToId: string | null }, callerStaffId?: string) {
    if (callerStaffId && row.assignedToId !== callerStaffId) throw new ForbiddenException('Not your customer');
  }

  /** Real-world ask (2026-12-22): nothing stopped a double-click, or a
   * guest getting called twice within minutes, from logging two call
   * attempts back to back — both a protection for the guest's actual
   * phone/WhatsApp experience and against an accidental duplicate log
   * inflating call-count metrics. A genuinely-due scheduled callback
   * (nextFollowUpAt already passed) is exempt — that's an intentional,
   * scheduled second call, not a spam risk. */
  private static readonly CALL_COOLDOWN_MS = 2 * 3600000; // 2 hours
  private async assertNotTooSoon(lastCallAt: Date | null, nextFollowUpAt: Date | null, force: boolean | undefined) {
    if (force || !lastCallAt) return;
    const dueNow = nextFollowUpAt && nextFollowUpAt.getTime() <= Date.now();
    if (dueNow) return;
    if (Date.now() - lastCallAt.getTime() < SalesCallingService.CALL_COOLDOWN_MS) {
      throw new BadRequestException(`Called ${Math.round((Date.now() - lastCallAt.getTime()) / 60000)} min ago — wait before logging another call, or confirm to log anyway`);
    }
  }

  async logCartCall(cartId: string, loggedByStaffId: string, outcome: string, note: string | undefined, nextFollowUpAt: string | undefined, callerStaffId?: string, force?: boolean) {
    if (!SALES_CALL_OUTCOMES.includes(outcome as (typeof SALES_CALL_OUTCOMES)[number])) throw new BadRequestException('Invalid outcome');
    const cart = await this.prisma.cart.findUnique({ where: { id: cartId } });
    if (!cart) throw new NotFoundException('Cart not found');
    this.assertOwnsCart(cart, callerStaffId);
    await this.assertNotTooSoon(cart.contactedAt, cart.nextFollowUpAt, force);

    await this.prisma.callLog.create({ data: { staffId: loggedByStaffId, cartId, outcome, note } });
    await this.prisma.cart.update({
      where: { id: cartId },
      data: {
        contactedAt: new Date(),
        followUpOutcome: OUTCOME_TO_LEGACY_CART_OUTCOME[outcome] ?? cart.followUpOutcome,
        followUpNote: note,
        salesStatus: OUTCOME_TO_STATUS[outcome] ?? cart.salesStatus,
        nextFollowUpAt: nextFollowUpAt ? new Date(nextFollowUpAt) : null,
        reminderSentAt: null, // fresh callback (or clearing one) always resets eligibility for its own reminder
        pendingConversionConfirm: false, // any real call logged here supersedes an unconfirmed auto-flag
      },
    });

    // The ONLY place a cart-recovery sale ever gets sales-calling credit —
    // see Booking.salesAttributedToId's own schema comment for why this
    // moved here from automatic booking-time stamping (Saket's correction,
    // 2026-12-22). Scoped to this cart's own event, not just the user, so
    // a different booking the same guest made elsewhere never gets
    // credited by accident.
    if (outcome === 'converted') {
      const recent = await this.prisma.booking.findFirst({
        where: { userId: cart.userId, eventId: cart.eventId, salesAttributedToId: null, status: 'confirmed', subtotal: { gt: 0 } },
        orderBy: { createdAt: 'desc' },
      });
      if (recent) await this.prisma.booking.update({ where: { id: recent.id }, data: { salesAttributedToId: cart.assignedToId } });
      // Every conversion notifies — whether a Sales Person just logged it
      // live or it was auto-detected from a booking (flagPossibleConversion
      // below calls this same method), so there's exactly one notification
      // per conversion either way, never zero and never doubled (Saket's
      // ask, 2026-12-23). Names the guest and deep-links to a booking-
      // detail view scoped under THIS module's own permission — the real
      // Bookings module needs 'Bookings' view, which Sales roles
      // deliberately don't have, so linking there just 403'd silently
      // (real bug caught 2026-12-23: "clicking it isn't showing anything").
      if (cart.assignedToId) {
        const guestName = recent?.mainGuest ?? 'a guest';
        const link = recent ? `/sales-calling/booking/${encodeURIComponent(recent.id)}` : '/sales-calling/carts';
        await this.notifications.notifyStaff(cart.assignedToId, '🎉', `Converted — ${guestName} just booked this event.`, link);
      }
    }
    // See updateCustomerProfile's comment on why this returns explicitly
    // rather than implicitly resolving to undefined.
    return { ok: true as const };
  }

  async logCustomerCall(outreachId: string, loggedByStaffId: string, outcome: string, note: string | undefined, nextFollowUpAt: string | undefined, callerStaffId?: string, force?: boolean) {
    if (!SALES_CALL_OUTCOMES.includes(outcome as (typeof SALES_CALL_OUTCOMES)[number])) throw new BadRequestException('Invalid outcome');
    const row = await this.prisma.customerOutreach.findUnique({ where: { id: outreachId } });
    if (!row) throw new NotFoundException('Customer not found');
    this.assertOwnsCustomer(row, callerStaffId);
    await this.assertNotTooSoon(row.lastCallAt, row.nextFollowUpAt, force);

    await this.prisma.callLog.create({ data: { staffId: loggedByStaffId, customerOutreachId: outreachId, outcome, note } });
    await this.prisma.customerOutreach.update({
      where: { id: outreachId },
      data: {
        status: OUTCOME_TO_STATUS[outcome] ?? row.status,
        callAttempts: { increment: 1 },
        lastCallAt: new Date(),
        note,
        nextFollowUpAt: nextFollowUpAt ? new Date(nextFollowUpAt) : null,
        reminderSentAt: null,
        pendingConversionConfirm: false,
      },
    });

    // Same "only at the moment of Converted" rule as logCartCall — this
    // queue isn't tied to one event, so there's no eventId to scope by;
    // best-effort attach to this user's most recent still-unattributed
    // paid confirmed booking instead, so a call that closed right then
    // doesn't need a separate manual booking-picker step. A booking made
    // through a different channel days later, or one that already has its
    // own attribution, is left alone rather than guessed at.
    if (outcome === 'converted') {
      const recent = await this.prisma.booking.findFirst({
        where: { userId: row.userId, salesAttributedToId: null, status: 'confirmed', subtotal: { gt: 0 } },
        orderBy: { createdAt: 'desc' },
      });
      if (recent) await this.prisma.booking.update({ where: { id: recent.id }, data: { salesAttributedToId: row.assignedToId } });
      // Same "every conversion notifies exactly once, names the guest,
      // links to the scoped booking-detail view" rule as logCartCall.
      if (row.assignedToId) {
        const guestName = recent?.mainGuest ?? 'a customer';
        const link = recent ? `/sales-calling/booking/${encodeURIComponent(recent.id)}` : '/sales-calling/customers';
        await this.notifications.notifyStaff(row.assignedToId, '🎉', `Converted — ${guestName} just made a paid booking.`, link);
      }
    }
    return { ok: true as const };
  }

  /** Called right after a real paid, confirmed booking is created
   * (BookingsService) — catches the common real-world gap where a guest a
   * Sales Person already called just goes ahead and books on their own,
   * and nobody tells the sales team. Originally required a human confirm
   * click before any credit moved; changed 2026-12-23 (Saket's explicit
   * follow-up, after a real case — Bhushan Dongre — sat un-converted with
   * no visible confirmation prompt) to flip straight to Converted itself,
   * via the exact same logCartCall/logCustomerCall 'converted' path a live
   * call would use — that path's own notifyStaff call covers telling the
   * Sales Person (and, via NotificationsService.list's role branch, any
   * Sales Manager) too, so nothing extra is needed here. Fire-and-forget:
   * never blocks the booking it's attached to. */
  async flagPossibleConversion(userId: string, eventId: string) {
    try {
      const cart = await this.prisma.cart.findFirst({
        where: { userId, eventId, assignedToId: { not: null }, salesStatus: { not: 'Converted' } },
        orderBy: { createdAt: 'desc' },
      });
      if (cart?.assignedToId) {
        await this.logCartCall(cart.id, cart.assignedToId, 'converted', 'Auto-converted: guest booked this event after our call', undefined);
      }

      const outreach = await this.prisma.customerOutreach.findFirst({
        where: { userId, assignedToId: { not: null }, status: { not: 'Converted' } },
      });
      if (outreach?.assignedToId) {
        await this.logCustomerCall(outreach.id, outreach.assignedToId, 'converted', 'Auto-converted: guest made a paid booking after our call', undefined);
      }
    } catch {
      // Never let the auto-conversion/notification path fail the booking itself.
    }
  }

  /** A guest queued with no city on file (see SalesAssignmentService's
   * NO_CITY_FALLBACK) is exactly who this call is FOR — the assigned Sales
   * Person asks for their real city (and gender, while they're on the
   * phone) and fills it in here. Writes straight to the real User profile,
   * not just this row's denormalized copy, so it's the actual fix, not a
   * local-only note. Same ownership check as logging a call — a Sales
   * Person can only edit their own assigned customers.
   *
   * lastLoginPlatform follows the exact same manual-override pattern
   * CustomersService.update already uses for the main Customers directory
   * (Saket's ask, 2026-12-23) — asking "do you have the app?" on the call
   * is the one way to correct a stale lastLoginPlatform for a guest who
   * genuinely has the app but last verified OTP on web (or vice versa);
   * the next real OTP verify from either surface still overwrites it. */
  async updateCustomerProfile(outreachId: string, patch: { city?: string; gender?: string; lastLoginPlatform?: 'app' | 'web' }, callerStaffId?: string) {
    const row = await this.prisma.customerOutreach.findUnique({ where: { id: outreachId } });
    if (!row) throw new NotFoundException('Customer not found');
    this.assertOwnsCustomer(row, callerStaffId);

    const city = patch.city?.trim();
    const gender = patch.gender?.trim();
    if (city) await this.prisma.user.update({ where: { id: row.userId }, data: { city } });
    if (gender) await this.prisma.user.update({ where: { id: row.userId }, data: { gender } });
    if (patch.lastLoginPlatform) await this.prisma.user.update({ where: { id: row.userId }, data: { lastLoginPlatform: patch.lastLoginPlatform } });
    if (city) await this.prisma.customerOutreach.update({ where: { id: outreachId }, data: { city } });
    // Explicit return — this handler used to implicitly return undefined,
    // which sends an empty 200 body; the frontend's res.json() then throws
    // on the empty body (valid JSON can't be zero bytes) and the UI shows
    // a generic "Failed to save" even though the write actually succeeded.
    // Real bug caught 2026-12-23 via the new app-platform dropdown.
    return { ok: true as const };
  }

  /** Manager-only override — the one deliberate exception to "first touch
   * wins forever": a genuine mis-assignment correction. Moves both the
   * cart/customer row AND the underlying user's sticky attribution, same
   * as redistributeStaffBacklog does on pause/removal. */
  /** Every manual reassign gets its own SalesReassignmentLog row (Saket's
   * audit-trail ask, 2026-12-22) — real-money credit moves the instant
   * assignedToId changes, so "who moved this, from whom, when" needs its
   * own durable record, not just the current assignedToId overwriting
   * whatever it used to be. */
  async reassignCart(cartId: string, newStaffId: string, reassignedById: string) {
    const cart = await this.prisma.cart.findUnique({ where: { id: cartId }, select: { userId: true, assignedToId: true } });
    if (!cart) throw new NotFoundException('Cart not found');
    await this.prisma.cart.update({ where: { id: cartId }, data: { assignedToId: newStaffId } });
    await this.prisma.user.updateMany({ where: { id: cart.userId }, data: { salesAttributedToId: newStaffId } });
    await this.prisma.salesReassignmentLog.create({ data: { targetType: 'cart', targetId: cartId, fromStaffId: cart.assignedToId, toStaffId: newStaffId, reassignedById } });
    return { ok: true as const };
  }

  async reassignCustomer(outreachId: string, newStaffId: string, reassignedById: string) {
    const row = await this.prisma.customerOutreach.findUnique({ where: { id: outreachId }, select: { userId: true, assignedToId: true } });
    if (!row) throw new NotFoundException('Customer not found');
    await this.prisma.customerOutreach.update({ where: { id: outreachId }, data: { assignedToId: newStaffId } });
    await this.prisma.user.updateMany({ where: { id: row.userId }, data: { salesAttributedToId: newStaffId } });
    await this.prisma.salesReassignmentLog.create({ data: { targetType: 'customer', targetId: outreachId, fromStaffId: row.assignedToId, toStaffId: newStaffId, reassignedById } });
    return { ok: true as const };
  }

  /** Audit viewer — most recent reassignments across both queues, newest
   * first. SalesReassignmentLog keeps plain string ids (no FK relations —
   * a reassign shouldn't ever be blocked by a later-deleted Staff row), so
   * names are resolved here with one extra lookup rather than a Prisma
   * include. */
  async reassignmentLog() {
    const logs = await this.prisma.salesReassignmentLog.findMany({ take: 100, orderBy: { createdAt: 'desc' } });
    const staffIds = [...new Set(logs.flatMap((l) => [l.fromStaffId, l.toStaffId, l.reassignedById].filter((x): x is string => !!x)))];
    const staff = await this.prisma.staff.findMany({ where: { id: { in: staffIds } }, select: { id: true, name: true } });
    const nameOf = (id: string | null) => (id ? staff.find((s) => s.id === id)?.name ?? 'Unknown' : '—');
    return logs.map((l) => ({ ...l, fromStaffName: nameOf(l.fromStaffId), toStaffName: nameOf(l.toStaffId), reassignedByName: nameOf(l.reassignedById) }));
  }

  /** Manager-only — active Sales roster for the reassign dropdown + the
   * city-coverage/target editor. */
  async listSalesStaff() {
    return this.prisma.staff.findMany({
      where: { roleName: { in: ['Sales Manager', 'Sales Person'] } },
      select: { id: true, name: true, email: true, roleName: true, salesCities: true, salesQueues: true, salesActive: true, callTarget: true, conversionTarget: true, incentiveMonthlyTarget: true, city: true, phone: true },
      orderBy: { name: 'asc' },
    });
  }

  /** On-demand version of the redistribution a pause already triggers
   * automatically — a Sales Manager can split someone's current open
   * backlog across the rest of the team without pausing them at all
   * (Saket's ask, 2026-12-27). */
  async redistributeStaffBacklog(id: string) {
    const staff = await this.prisma.staff.findUnique({ where: { id } });
    if (!staff) throw new NotFoundException('Staff not found');
    return this.assignment.redistributeStaffBacklog(id);
  }

  /** The actual "share old data too, evenly" action — see
   * SalesAssignmentService.rebalanceCityQueue's own comment for why this
   * pools by current assignment rather than a city text field. */
  async rebalanceCityQueue(city: string, queueType: 'cart' | 'customer') {
    if (!city?.trim()) throw new BadRequestException('city is required');
    if (queueType !== 'cart' && queueType !== 'customer') throw new BadRequestException('queueType must be "cart" or "customer"');
    return this.assignment.rebalanceCityQueue(city.trim(), queueType);
  }

  async updateSalesStaff(id: string, patch: { salesCities?: string[]; salesQueues?: string[]; salesActive?: boolean; callTarget?: number | null; conversionTarget?: number | null; incentiveMonthlyTarget?: number; phone?: string }) {
    const staff = await this.prisma.staff.findUnique({ where: { id } });
    if (!staff) throw new NotFoundException('Staff not found');
    const wasActive = staff.salesActive;
    // Title-cased so "nagpur" and "Nagpur" always end up stored the same
    // way — SalesAssignmentService.eligibleStaffForCity matches case-
    // insensitively too, but normalizing here keeps the roster page's own
    // display honest instead of just quietly tolerating the typo forever.
    const normalized = {
      ...patch,
      salesCities: patch.salesCities?.map((c) => c.trim().replace(/\w\S*/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase())),
      phone: patch.phone?.trim(),
    };
    const updated = await this.prisma.staff.update({ where: { id }, data: normalized });
    if (wasActive && patch.salesActive === false) {
      const { carts, customers } = await this.assignment.redistributeStaffBacklog(id);
      return { ...updated, redistributed: { carts, customers } };
    }
    return updated;
  }

  /** Manager-only settings for the program itself — the no-city fallback
   * and the incentive rate/brackets, previously hardcoded constants
   * (Saket's "admin-editable" ask, 2026-12-22). Lives under this
   * controller (not the general admin Settings page) since a Sales
   * Manager has no access to that page's own module. */
  async getSettings() {
    const s = await this.prisma.platformSettings.findUnique({ where: { id: 'main' } });
    return {
      salesNoCityFallbackCity: s?.salesNoCityFallbackCity ?? 'Nagpur',
      salesIncentiveLowRate: s?.salesIncentiveLowRate ?? 0.005,
      salesIncentiveHighRate: s?.salesIncentiveHighRate ?? 0.01,
      salesIncentiveBracketLow: s?.salesIncentiveBracketLow ?? 6,
      salesIncentiveBracketHigh: s?.salesIncentiveBracketHigh ?? 10,
    };
  }

  async updateSettings(patch: {
    salesNoCityFallbackCity?: string; salesIncentiveLowRate?: number; salesIncentiveHighRate?: number;
    salesIncentiveBracketLow?: number; salesIncentiveBracketHigh?: number;
  }) {
    return this.prisma.platformSettings.upsert({ where: { id: 'main' }, create: { id: 'main', ...patch }, update: patch });
  }

  /** Manager-only — per-Sales-Person performance, the actual "reports"
   * deliverable from the original design discussion. Everything here is
   * derived straight from existing data (CallLog, Cart.salesStatus,
   * CustomerOutreach.status, Booking.salesAttributedToId) — no separate
   * tracking table, so it can never drift from what the queue pages
   * themselves show. */
  async managerDashboard(monthRef: Date = new Date()) {
    const staff = await this.prisma.staff.findMany({
      where: { roleName: 'Sales Person' },
      select: { id: true, name: true, email: true, salesCities: true, salesActive: true, callTarget: true, conversionTarget: true, incentiveMonthlyTarget: true },
      orderBy: { name: 'asc' },
    });

    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 3600000);

    return Promise.all(
      staff.map(async (s) => {
        const [
          callsToday, conversionsThisWeek,
          assignedCarts, contactedCarts, convertedCarts,
          assignedCustomers, contactedCustomers, convertedCustomers,
          bookingsAttributed, revenueAttributed,
        ] = await Promise.all([
          this.prisma.callLog.count({ where: { staffId: s.id, calledAt: { gte: startOfToday } } }),
          this.prisma.booking.count({ where: { salesAttributedToId: s.id, status: 'confirmed', createdAt: { gte: sevenDaysAgo } } }),
          this.prisma.cart.count({ where: { assignedToId: s.id } }),
          this.prisma.cart.count({ where: { assignedToId: s.id, salesStatus: { not: 'New' } } }),
          this.prisma.cart.count({ where: { assignedToId: s.id, salesStatus: 'Converted' } }),
          this.prisma.customerOutreach.count({ where: { assignedToId: s.id } }),
          this.prisma.customerOutreach.count({ where: { assignedToId: s.id, status: { not: 'New' } } }),
          this.prisma.customerOutreach.count({ where: { assignedToId: s.id, status: 'Converted' } }),
          this.prisma.booking.count({ where: { salesAttributedToId: s.id, status: 'confirmed' } }),
          this.prisma.booking.aggregate({ where: { salesAttributedToId: s.id, status: 'confirmed' }, _sum: { total: true } }),
        ]);

        const monthIncentive = await this.incentive.computeForMonth(s.id, monthRef);

        return {
          ...s,
          callsToday,
          conversionsThisWeek,
          assignedCarts, contactedCarts, convertedCarts,
          assignedCustomers, contactedCustomers, convertedCustomers,
          bookingsAttributed,
          revenueAttributed: revenueAttributed._sum.total ?? 0,
          bookingsThisMonth: monthIncentive.qualifyingBookings,
          incomeBeforeTarget: 'incomeBeforeTarget' in monthIncentive ? monthIncentive.incomeBeforeTarget : 0,
          incomeAfterTarget: monthIncentive.incomeBase,
          incentiveThisMonth: monthIncentive.incentiveAmount,
        };
      }),
    );
  }

  /** A lightweight booking-detail view scoped to THIS module's own
   * permission, not the real Bookings module (which needs its own 'view'
   * bit Sales roles deliberately don't have — clicking a converted-booking
   * notification into the real /bookings/:id page just 403'd with nothing
   * shown, real bug caught 2026-12-23). Only ever resolves a booking that
   * the sales-calling program itself actually touched (salesAttributedToId
   * set) — not a backdoor into arbitrary booking data. A scoped Sales
   * Person may only open their own attributed bookings; a Sales Manager
   * (callerStaffId undefined) can open any. */
  async bookingDetailForNotification(bookingId: string, callerStaffId?: string) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      select: {
        id: true, createdAt: true, mainGuest: true, whatsapp: true, qty: true, total: true, subtotal: true,
        commission: true, status: true, salesAttributedToId: true,
        event: { select: { title: true, slug: true, date: true } },
      },
    });
    if (!booking || !booking.salesAttributedToId) throw new NotFoundException('Booking not found');
    if (callerStaffId && booking.salesAttributedToId !== callerStaffId) throw new ForbiddenException('Not your booking');
    return booking;
  }
}
