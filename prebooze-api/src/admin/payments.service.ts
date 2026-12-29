import { BadRequestException, Injectable } from '@nestjs/common';
import type { BookingStatus } from '@prisma/client';
import { PrismaService } from '../prisma.service';
import { CatalogService } from '../catalog/catalog.service';
import { NotificationsService } from './notifications.service';
import { EmailService } from '../notifications/email';
import { money } from '../notifications/email-templates';
import { computePayoutBreakdown } from '../common/payout-breakdown';
import { InvoicesService } from '../invoices/invoices.service';

const LIVE_BOOKING_STATUSES: BookingStatus[] = ['confirmed', 'refund_requested'];

// The real operational pipeline behind every self-serve withdrawal request
// (2026-09-18) — see OrganizerLedgerTx.withdrawalStatus in schema.prisma for
// the full design note. Forward-only; 'rejected' is reachable from any
// non-terminal status but never appears in this order (see advanceWithdrawal).
const PIPELINE_ORDER = ['requested', 'received', 'initiated', 'processed', 'complete'] as const;
type PipelineStatus = (typeof PIPELINE_ORDER)[number];

/** prebooze-admin's /payments page — distinct from Reports (platform P&L)
 * and Ledger (internal income/expense book): this is the per-event,
 * per-organizer payout register with a literal "run the batch" action.
 * "Payouts due", "Withdrawal requests", "Transactions" and "Refunds" are
 * real; "Disputes" remains the mock's self-admitted placeholder ("coming
 * with backend integration") — there's no dispute/chargeback concept
 * anywhere in the system to back it (no model, no Razorpay webhook). */
@Injectable()
export class PaymentsService {
  constructor(
    private prisma: PrismaService,
    private notifications: NotificationsService,
    private email: EmailService,
    private invoices: InvoicesService,
  ) {}

  /** Real current withdrawable balance for one payee — the actual source of
   * truth (sale/refund/withdrawal, all-time), same aggregate
   * OrganizerService.withdraw/VenueService.withdraw themselves check before
   * letting a self-serve withdrawal through. Used below to cap "due" at
   * what's genuinely still sitting uncollected, and to gate markPaid() —
   * see the 2026-09-17 fix note on markPaid for why this exists. */
  private async payeeBalance(payeeType: 'organizer' | 'venue', payeeId: string): Promise<number> {
    const agg = payeeType === 'organizer'
      ? await this.prisma.organizerLedgerTx.aggregate({ where: { organizerId: payeeId }, _sum: { amount: true } })
      : await this.prisma.venueLedgerTx.aggregate({ where: { venueId: payeeId }, _sum: { amount: true } });
    return agg._sum.amount ?? 0;
  }

  private async defaultPaymentProfile(payeeType: 'organizer' | 'venue', payeeId: string) {
    return payeeType === 'organizer'
      ? this.prisma.paymentProfile.findFirst({ where: { organizerId: payeeId, isDefault: true } })
      : this.prisma.venuePaymentProfile.findFirst({ where: { venueId: payeeId, isDefault: true } });
  }

  /** organizerId/venueId → the userId to notify — a real transfer or a
   * rejection both need to reach the actual person, not just update a row. */
  private async payeeUser(payeeType: 'organizer' | 'venue', payeeId: string) {
    const row = payeeType === 'organizer'
      ? await this.prisma.organizer.findUnique({ where: { id: payeeId }, select: { userId: true } })
      : await this.prisma.venue.findUnique({ where: { id: payeeId }, select: { userId: true } });
    if (!row?.userId) return null;
    return this.prisma.user.findUnique({ where: { id: row.userId } });
  }

  /** Every non-draft, already-happened event's own revenue/commission/net —
   * the one real computation both payoutsDue() (grouped by payee) and
   * payeeDetail() (scoped to one payee) build on, so the two screens can
   * never show different numbers for the same event — and the one
   * markPaid() itself now also calls, so what's shown as "due" and what
   * actually gets paid can never drift apart (real past bug class: several
   * call sites used to each recompute `revenue * commission / 100` inline
   * — harmless while that was the only deduction, but exactly the kind of
   * duplication that silently diverges the moment a second deduction
   * (commission GST, TCS) enters the picture). */
  private async eventPayoutRows() {
    const events = await this.prisma.event.findMany({
      where: { status: { not: 'draft' }, commission: { not: null } },
      select: {
        id: true, title: true, date: true, durationHrs: true, seriesEndDate: true, commission: true, paidOut: true, payoutUtr: true, organizerId: true, venueId: true, hostedByVenue: true,
        organizer: { select: { brandName: true, state: true } }, venue: { select: { name: true, state: true } },
      },
    }).then((rows) => rows.filter((e) => CatalogService.isEventOver(e)));
    const revenueByEvent = await this.prisma.booking.groupBy({
      by: ['eventId'],
      where: { status: { in: LIVE_BOOKING_STATUSES } },
      _sum: { subtotal: true },
    });
    const revMap = new Map(revenueByEvent.map((r) => [r.eventId, r._sum.subtotal ?? 0]));
    const settings = await this.prisma.platformSettings.findUnique({ where: { id: 'main' } });

    return events.map((e) => {
      const revenue = revMap.get(e.id) ?? 0;
      const payeeType: 'organizer' | 'venue' | null = e.organizerId ? 'organizer' : e.venueId ? 'venue' : null;
      const payeeId = e.organizerId ?? e.venueId ?? null;
      // This is an aggregate display view (whole-event revenue, not
      // booking-by-booking), so it can't see any promoter-markup exception
      // a specific booking might have had — commission is simply
      // revenue * commission%, same as this screen always computed it, fed
      // into the same shared breakdown every other screen and the real
      // per-booking credit (BookingsService) use.
      const commissionAmt = Math.round((revenue * (e.commission as number)) / 100);
      const breakdown = computePayoutBreakdown({
        preTcsCredit: revenue - commissionAmt, ticketSubtotal: revenue, commissionAmt,
        payeeState: e.organizer?.state ?? e.venue?.state ?? null,
        gstEnabled: settings?.gstEnabled ?? false, commissionGstPct: settings?.commissionGstPct ?? 18,
        tcsEnabled: settings?.tcsEnabled ?? false, tcsPct: settings?.tcsPct ?? 0.5,
      });
      return {
        id: e.id,
        title: e.title,
        date: e.date,
        organizer: e.organizer?.brandName ?? e.venue?.name ?? '—',
        payeeType,
        payeeId,
        revenue,
        commission: e.commission,
        commissionAmt: breakdown.commissionAmt,
        commissionGstAmount: breakdown.commissionGst.gstAmount,
        tcsAmount: breakdown.tcsAmount,
        net: breakdown.net,
        paidOut: e.paidOut,
        payoutUtr: e.payoutUtr,
      };
    });
  }

  /** Every finished event's own revenue/commission/payout, all-time, not
   * just what's currently due (2026-09-18) — "Payouts due" is a work queue
   * (only unpaid, only visible payees), this is the real full accounting
   * record: what we've collected and kept as commission, event by event,
   * since day one. Newest first.
   *
   * Deliberately does NOT return a "total paid out" figure here — summing
   * this list's own `paidOut` flags would undercount: a self-serve
   * withdrawal (OrganizerService.withdraw / VenueService.withdraw) doesn't
   * set any event's `paidOut` flag at all, it's not tied to one specific
   * event. The one real "how much have we actually sent out, all-time"
   * number lives on the page's shared KPI row, computed from the withdrawal
   * ledger itself (every 'complete' row, whichever route it came through)
   * — see Payments.tsx — precisely so there's never two different
   * "paid out" totals on the same screen that can quietly drift apart. */
  async allEventsPayout() {
    const rows = await this.eventPayoutRows();
    const collected = rows.reduce((a, r) => a + r.revenue, 0);
    const commissionKept = rows.reduce((a, r) => a + r.commissionAmt, 0);
    const sorted = [...rows].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    return { rows: sorted, collected, commissionKept };
  }

  /** Whether this payee has ever had ANY withdrawal-type ledger row (open,
   * complete, or rejected-then-reversed — doesn't matter which). Used to
   * tell a real "this money already went out another door" gap apart from
   * a pure rounding-drift gap in markPaid: if there's no withdrawal row at
   * all, nothing could possibly have been withdrawn, so a small net-vs-
   * balance mismatch can only be the per-booking-vs-per-event rounding
   * difference documented on computePayoutBreakdown's call sites — real
   * case found 2026-11-24 (Mastis Entertainments, ₹6,799 event net vs
   * ₹6,796 ledger balance, zero withdrawal rows in their entire history). */
  private async hasAnyWithdrawalRow(payeeType: 'organizer' | 'venue', payeeId: string): Promise<boolean> {
    const count = payeeType === 'organizer'
      ? await this.prisma.organizerLedgerTx.count({ where: { organizerId: payeeId, type: 'withdrawal' } })
      : await this.prisma.venueLedgerTx.count({ where: { venueId: payeeId, type: 'withdrawal' } });
    return count > 0;
  }

  /** organizerId/venueId → payees with a self-serve withdrawal request admin
   * hasn't resolved yet (not yet 'complete' or 'rejected') — see
   * payoutsDue's use of this for why these get hidden from that list. */
  private async openWithdrawalPayees(): Promise<Set<string>> {
    const [openOrg, openVenue] = await Promise.all([
      this.prisma.organizerLedgerTx.findMany({ where: { type: 'withdrawal', withdrawalStatus: { notIn: ['complete', 'rejected'] } }, select: { organizerId: true } }),
      this.prisma.venueLedgerTx.findMany({ where: { type: 'withdrawal', withdrawalStatus: { notIn: ['complete', 'rejected'] } }, select: { venueId: true } }),
    ]);
    return new Set<string>([
      ...openOrg.map((r) => `organizer:${r.organizerId}`),
      ...openVenue.map((r) => `venue:${r.venueId}`),
    ]);
  }

  /** One row per payee, not per event (2026-09-18) — a payee with ten small
   * events used to mean ten separate "Payouts due" rows to individually
   * click "Mark paid" on; now it's one entry with an event count, and the
   * per-event commission breakdown lives on that payee's own detail page
   * (payeeDetail below) instead of cluttering this work queue. */
  async payoutsDue() {
    const rows = await this.eventPayoutRows();

    // Real-picture fix (2026-09-17, round 2): a payee who has already filed
    // a self-serve withdrawal request admin hasn't resolved yet shouldn't
    // also show up here — that's the exact "two screens for the same money"
    // confusion this whole fix was about. Once their open request is
    // resolved (see advanceWithdrawal), any of their events still genuinely
    // due reappear here normally.
    const openWithdrawalPayees = await this.openWithdrawalPayees();
    const due = rows.filter((r) => !r.paidOut && r.payeeType && r.payeeId && !openWithdrawalPayees.has(`${r.payeeType}:${r.payeeId}`));

    const payeeKeys = [...new Set(due.map((r) => `${r.payeeType}:${r.payeeId}`))];
    const balanceByPayee = new Map<string, number>();
    await Promise.all(payeeKeys.map(async (key) => {
      const [payeeType, payeeId] = key.split(':') as ['organizer' | 'venue', string];
      balanceByPayee.set(key, await this.payeeBalance(payeeType, payeeId));
    }));

    // Real-picture fix (2026-09-17): this used to sum every not-yet-paidOut
    // event's `net` regardless of whether the payee had already pulled that
    // exact money out via self-serve withdraw — a completely separate,
    // unlinked flow. Capping each payee's total "due" at their real current
    // ledger balance (which already nets out any self-serve withdrawal) is
    // what makes this figure trustworthy — it can now never overstate
    // what's genuinely still uncollected.
    const grouped = new Map<string, { payeeType: 'organizer' | 'venue'; payeeId: string; payeeName: string; eventCount: number; naiveNet: number }>();
    for (const r of due) {
      const key = `${r.payeeType}:${r.payeeId}`;
      const g = grouped.get(key) ?? { payeeType: r.payeeType as 'organizer' | 'venue', payeeId: r.payeeId as string, payeeName: r.organizer, eventCount: 0, naiveNet: 0 };
      g.eventCount += 1;
      g.naiveNet += r.net;
      grouped.set(key, g);
    }

    const payeeRows = [...grouped.values()].map((g) => {
      const key = `${g.payeeType}:${g.payeeId}`;
      const payeeBalance = balanceByPayee.get(key) ?? 0;
      return {
        payeeType: g.payeeType,
        payeeId: g.payeeId,
        payeeName: g.payeeName,
        eventCount: g.eventCount,
        due: Math.max(0, Math.min(g.naiveNet, payeeBalance)),
        payeeBalance,
      };
    }).filter((r) => r.due > 0); // nothing left to actually pay this payee (e.g. every one of their events nets to ₹0) isn't a queue item

    const collected = rows.reduce((a, r) => a + r.revenue, 0);
    const commissionKept = rows.reduce((a, r) => a + r.commissionAmt, 0);
    const dueTotal = payeeRows.reduce((a, r) => a + r.due, 0);

    return { rows: payeeRows, collected, commissionKept, dueTotal };
  }

  /** Flat per-event feed behind /payments/run's bulk "select several, enter
   * a UTR for each, confirm all at once" tool — payoutsDue() above groups by
   * payee for the main work queue, but batch-processing several DIFFERENT
   * events (each its own real bank transfer, so each still needs its own
   * UTR either way) is still a real, distinct workflow worth keeping a flat
   * list for. Same visibility rules as payoutsDue (event happened, not
   * already paid, payee has no open self-serve withdrawal request). */
  async payoutsDueEvents() {
    const rows = await this.eventPayoutRows();
    const openWithdrawalPayees = await this.openWithdrawalPayees();
    const due = rows.filter((r) => !r.paidOut && r.payeeType && r.payeeId && !openWithdrawalPayees.has(`${r.payeeType}:${r.payeeId}`));
    const payeeKeys = [...new Set(due.map((r) => `${r.payeeType}:${r.payeeId}`))];
    const balanceByPayee = new Map<string, number>();
    await Promise.all(payeeKeys.map(async (key) => {
      const [payeeType, payeeId] = key.split(':') as ['organizer' | 'venue', string];
      balanceByPayee.set(key, await this.payeeBalance(payeeType, payeeId));
    }));
    return due.map((r) => ({ ...r, payeeBalance: balanceByPayee.get(`${r.payeeType}:${r.payeeId}`) ?? 0 }));
  }

  /** Everything staff need for one payee in one screen (2026-09-18) — bank
   * details (fetched by the frontend from the existing payment-profiles
   * endpoint, same data admin already had), every event's own commission
   * breakdown (paid and due, so this is the real historical record that
   * used to live in the flat "Payouts due" list), and the full self-serve
   * withdrawal history with its real status timeline. */
  async payeeDetail(payeeType: 'organizer' | 'venue', payeeId: string) {
    const allRows = await this.eventPayoutRows();
    const events = allRows.filter((r) => r.payeeType === payeeType && r.payeeId === payeeId);
    const balance = await this.payeeBalance(payeeType, payeeId);
    const payeeName = events[0]?.organizer ?? (payeeType === 'organizer'
      ? (await this.prisma.organizer.findUnique({ where: { id: payeeId }, select: { brandName: true } }))?.brandName
      : (await this.prisma.venue.findUnique({ where: { id: payeeId }, select: { name: true } }))?.name) ?? '—';

    const naiveDue = events.filter((r) => !r.paidOut).reduce((a, r) => a + r.net, 0);
    const dueTotal = Math.max(0, Math.min(naiveDue, balance));
    // Real lifetime total — every sale/refund ledger row's own net (post
    // commission/GST/TCS), across this payee's entire history, regardless
    // of whether the event it came from has ended yet. Deliberately NOT
    // summed from `events` above (eventPayoutRows only includes events that
    // are already over) — that undercounts to zero for any payee whose
    // event hasn't ended, which is exactly the early-payout case this whole
    // screen exists for (real case: Bizarre Events had already earned and
    // withdrawn ₹42k+ from Sunburn NYE Reload days before it happened, but
    // this showed ₹0 lifetime earned because the event wasn't "over" yet).
    // Excludes type:'withdrawal' rows on purpose — those just move money
    // out, they're not a separate source of earning. Distinct from
    // `balance` (which nets out everything already withdrawn) — this is
    // "how much have they ever actually earned from us", not "how much is
    // currently sitting uncollected".
    const ledgerAgg = payeeType === 'organizer'
      ? await this.prisma.organizerLedgerTx.aggregate({ where: { organizerId: payeeId, type: { not: 'withdrawal' } }, _sum: { amount: true } })
      : await this.prisma.venueLedgerTx.aggregate({ where: { venueId: payeeId, type: { not: 'withdrawal' } }, _sum: { amount: true } });
    const lifetimeEarned = ledgerAgg._sum.amount ?? 0;

    const withdrawals = await this.payeeWithdrawals(payeeType, payeeId);
    const hasOpenWithdrawal = withdrawals.some((w) => w.status !== 'complete' && w.status !== 'rejected');

    return {
      payeeType, payeeId, payeeName, balance, dueTotal, lifetimeEarned, hasOpenWithdrawal,
      events: events.map((r) => ({ ...r, payeeBalance: r.paidOut ? null : balance })),
      withdrawals,
    };
  }

  /** What a withdrawal was actually built from: this payee's own events,
   * each with its own gross/commission/GST/TCS/net as of the moment the
   * withdrawal was requested — not "now". A self-serve withdraw() just
   * debits the payee's running ledger balance; it was never tied to one
   * specific sale row, so there's no literal FK from a withdrawal to the
   * bookings that funded it. This reconstructs it: for every event this
   * payee has ever had, sum only the bookings that existed by the
   * withdrawal's createdAt (anything booked after couldn't have funded a
   * request made before it existed), then run that revenue through the
   * exact same computePayoutBreakdown() every other screen uses — so this
   * never shows a different commission number than Payments.tsx would for
   * the same event once it's over.
   *
   * isEarly flags an event that hadn't ended yet at withdrawal time — that
   * revenue is confirmed-booking, pre-event money, not the final post-event
   * figure (refunds/no-shows after this point still land in the regular
   * ledger, just can't un-fund money already paid out). Built 2026-12-29
   * after a real case (Bizarre Events' Sunburn NYE Reload) where "early
   * payout, can I see it broke out commission correctly" had no direct
   * answer on this page — only the raw withdrawal amount and a dead-end
   * per-event table that only shows events once they're over. */
  private async withdrawalBreakdownForTx(payeeType: 'organizer' | 'venue', payeeId: string, withdrawalCreatedAt: Date) {
    const events = payeeType === 'organizer'
      ? await this.prisma.event.findMany({
          where: { OR: [{ organizerId: payeeId }, { collaboratorOrganizerIds: { has: payeeId } }] },
          select: { id: true, title: true, date: true, durationHrs: true, seriesEndDate: true, commission: true, organizer: { select: { state: true } } },
        })
      : await this.prisma.event.findMany({
          where: { venueId: payeeId },
          select: { id: true, title: true, date: true, durationHrs: true, seriesEndDate: true, commission: true, venue: { select: { state: true } } },
        });
    // Deliberately NOT filtering by event.date here — that's exactly backwards
    // for an early payout (the whole point of this method): the event date is
    // in the FUTURE relative to withdrawalCreatedAt for any pre-event
    // withdrawal, so an `e.date <= withdrawalCreatedAt` check would silently
    // drop the one event that actually funded it. The booking.createdAt
    // filter below already does the real "existed by request time" scoping.
    const withCommission = events.filter((e) => e.commission != null);
    if (!withCommission.length) return [];

    const revenueByEvent = await this.prisma.booking.groupBy({
      by: ['eventId'],
      where: { eventId: { in: withCommission.map((e) => e.id) }, status: { in: LIVE_BOOKING_STATUSES }, createdAt: { lte: withdrawalCreatedAt } },
      _sum: { subtotal: true },
    });
    const revMap = new Map(revenueByEvent.map((r) => [r.eventId, r._sum.subtotal ?? 0]));
    const settings = await this.prisma.platformSettings.findUnique({ where: { id: 'main' } });

    return withCommission
      .map((e) => {
        const revenue = revMap.get(e.id) ?? 0;
        if (revenue <= 0) return null;
        const commissionAmt = Math.round((revenue * (e.commission as number)) / 100);
        const breakdown = computePayoutBreakdown({
          preTcsCredit: revenue - commissionAmt, ticketSubtotal: revenue, commissionAmt,
          payeeState: ('organizer' in e ? e.organizer?.state : e.venue?.state) ?? null,
          gstEnabled: settings?.gstEnabled ?? false, commissionGstPct: settings?.commissionGstPct ?? 18,
          tcsEnabled: settings?.tcsEnabled ?? false, tcsPct: settings?.tcsPct ?? 0.5,
        });
        return {
          eventId: e.id,
          eventTitle: e.title,
          eventDate: e.date,
          revenue,
          commission: e.commission,
          commissionAmt: breakdown.commissionAmt,
          commissionGstAmount: breakdown.commissionGst.gstAmount,
          tcsAmount: breakdown.tcsAmount,
          net: breakdown.net,
          isEarly: !CatalogService.isEventOver(e, withdrawalCreatedAt),
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);
  }

  /** This one payee's self-serve withdrawal ledger rows, each carrying its
   * full PayoutStatusEvent timeline (oldest first, so the UI can render it
   * as a real chronological history) — the shared piece behind both
   * payeeDetail (admin) and, in shape, what the organizer/venue's own
   * payout-history page shows about themselves. */
  private async payeeWithdrawals(payeeType: 'organizer' | 'venue', payeeId: string) {
    const rows = payeeType === 'organizer'
      ? await this.prisma.organizerLedgerTx.findMany({ where: { organizerId: payeeId, type: 'withdrawal' }, orderBy: { createdAt: 'desc' } })
      : await this.prisma.venueLedgerTx.findMany({ where: { venueId: payeeId, type: 'withdrawal' }, orderBy: { createdAt: 'desc' } });
    if (!rows.length) return [];
    const events = await this.prisma.payoutStatusEvent.findMany({ where: { ledgerTxId: { in: rows.map((r) => r.id) } }, orderBy: { createdAt: 'asc' } });
    const eventsByTx = new Map<string, typeof events>();
    for (const e of events) eventsByTx.set(e.ledgerTxId, [...(eventsByTx.get(e.ledgerTxId) ?? []), e]);
    return Promise.all(rows.map(async (r) => {
      const breakdown = await this.withdrawalBreakdownForTx(payeeType, payeeId, r.createdAt);
      return {
        id: r.id,
        amount: Math.abs(r.amount),
        status: r.withdrawalStatus,
        rejectedReason: r.withdrawalRejectedReason,
        rejectionResolved: r.withdrawalRejectionResolved,
        utr: r.withdrawalPaidUtr,
        bankLast4: r.payoutBankLast4,
        accountHolderName: r.payoutAccountHolderName,
        ifsc: r.payoutIfsc,
        createdAt: r.createdAt,
        statusEvents: eventsByTx.get(r.id) ?? [],
        breakdown,
        commissionTotal: breakdown.reduce((a, b) => a + b.commissionAmt + b.commissionGstAmount + b.tcsAmount, 0),
        isEarlyPayout: breakdown.some((b) => b.isEarly),
      };
    }));
  }

  /** Manual only, one real transfer at a time — there's no real bank/IMPS
   * integration behind this (see BACKEND.md), so this used to auto-generate
   * a fake "UTR" and flip paidOut the instant someone clicked a button,
   * including for events that hadn't even happened yet via the auto-payout
   * cron. Now it just records the UTR the admin got from actually sending
   * the money themselves, after the fact — this is bookkeeping, not a
   * payment rail.
   *
   * 2026-09-17 fix: this used to be its own completely separate state
   * machine from OrganizerLedgerTx/VenueLedgerTx — nothing here ever
   * checked whether the payee had already self-withdrawn this exact money,
   * and marking an event paid never touched the ledger at all. Confirmed
   * via real production data that staff were already hitting this: an
   * organizer self-withdrew, then admin separately (and correctly, by
   * coincidence of careful manual bookkeeping) marked the same money paid
   * per-event. Now this checks the payee's real current balance first —
   * refusing outright if it doesn't cover the amount, which is exactly the
   * case where the money's already gone out via self-withdraw — and, on
   * success, writes a real ledger withdrawal row alongside the event flag
   * so the two can never drift apart again. */
  async markPaid(eventId: string, utr: string, staffEmail: string) {
    if (!utr?.trim()) throw new BadRequestException('Enter the real UTR / transaction reference for this transfer');
    const event = await this.prisma.event.findUnique({ where: { id: eventId }, include: { organizer: { select: { brandName: true, state: true } }, venue: { select: { name: true, state: true } } } });
    if (!event) throw new BadRequestException('Event not found');
    if (event.paidOut) throw new BadRequestException('This event is already marked paid');
    if (!CatalogService.isEventOver(event)) {
      throw new BadRequestException("This event hasn't happened yet — payouts can only be marked paid after the event completes");
    }
    const payeeType: 'organizer' | 'venue' | null = event.organizerId ? 'organizer' : event.venueId ? 'venue' : null;
    const payeeId = event.organizerId ?? event.venueId ?? null;
    if (!payeeType || !payeeId) throw new BadRequestException('This event has no organizer or venue to pay out to');

    const revenueAgg = await this.prisma.booking.aggregate({
      where: { eventId, status: { in: LIVE_BOOKING_STATUSES } },
      _sum: { subtotal: true },
    });
    const revenue = revenueAgg._sum.subtotal ?? 0;
    const commissionAmt = Math.round((revenue * (event.commission ?? 0)) / 100);
    // Same shared breakdown eventPayoutRows() (the "payouts due" screen) and
    // every per-booking credit (BookingsService) use — this is the exact
    // figure admin was shown before clicking "mark paid", so it can never
    // silently differ from what's actually withdrawn here.
    const settings = await this.prisma.platformSettings.findUnique({ where: { id: 'main' } });
    const breakdown = computePayoutBreakdown({
      preTcsCredit: revenue - commissionAmt, ticketSubtotal: revenue, commissionAmt,
      payeeState: event.organizer?.state ?? event.venue?.state ?? null,
      gstEnabled: settings?.gstEnabled ?? false, commissionGstPct: settings?.commissionGstPct ?? 18,
      tcsEnabled: settings?.tcsEnabled ?? false, tcsPct: settings?.tcsPct ?? 0.5,
    });
    const net = breakdown.net;

    const profile = await this.defaultPaymentProfile(payeeType, payeeId);
    if (!profile) {
      throw new BadRequestException(
        `Bank details not present — this ${payeeType} hasn't added a payment profile yet, so there's nowhere on file to record this payout against. Ask them to add one (Settings → Payment profiles) first.`
      );
    }

    const balance = await this.payeeBalance(payeeType, payeeId);
    let payable = net;
    if (net > balance) {
      const already = net - balance;
      // Real confusion this message used to cause: a self-serve withdrawal
      // reserves the balance the instant it's REQUESTED (OrganizerService.
      // withdraw), not once it's actually paid — so "already been
      // self-withdrawn" was flatly wrong whenever the real cause was a
      // still-pending request, not a completed payout. Distinguishes the
      // two using the exact same signal payeeDetail's hasOpenWithdrawal
      // already surfaces on the admin UI.
      const openWithdrawalPayees = already > 0 ? await this.openWithdrawalPayees() : null;
      const hasOpenWithdrawal = openWithdrawalPayees?.has(`${payeeType}:${payeeId}`) ?? false;

      // Real fix (2026-11-24, Mastis Entertainments): "already been
      // self-withdrawn" is only possible if a withdrawal row actually
      // exists for this payee. With none at all, the gap can only be
      // rounding drift — eventPayoutRows()/markPaid compute commission by
      // rounding once on the event's total revenue, while each booking's
      // own ledger sale row rounded its own slice independently at sale
      // time; summed across many bookings those two roundings can differ
      // by a few rupees with nothing ever having left the balance. Safe to
      // pay through in that case — capped at the real balance, since that
      // (not the naively-computed net) is what's genuinely owed.
      const hasWithdrawalHistory = !hasOpenWithdrawal && (await this.hasAnyWithdrawalRow(payeeType, payeeId));
      if (!hasOpenWithdrawal && !hasWithdrawalHistory) {
        payable = balance;
      } else {
        throw new BadRequestException(
          hasOpenWithdrawal
            ? `This event's payout is ₹${net.toLocaleString('en-IN')}, but only ₹${balance.toLocaleString('en-IN')} of that is still uncollected — the rest (₹${already.toLocaleString('en-IN')}) is reserved by a pending self-serve withdrawal request they haven't been paid yet. Check the Withdrawal requests tab before marking this paid.`
            : `This event's payout is ₹${net.toLocaleString('en-IN')}, but only ₹${balance.toLocaleString('en-IN')} of that is still uncollected — the rest (₹${already.toLocaleString('en-IN')}) has already been self-withdrawn and paid. Check the Withdrawal requests tab before marking this paid.`
        );
      }
    }

    // Born already at 'complete' — unlike a self-serve withdrawal, admin has
    // just told us the real transfer already happened (that's what the UTR
    // is), so there's no request→...→processed pipeline to walk through
    // here. Still gets one PayoutStatusEvent so it appears in this payee's
    // tracking timeline alongside their self-serve requests, not just as a
    // silent ledger row.
    const [updated, ledgerTx] = await this.prisma.$transaction([
      this.prisma.event.update({ where: { id: eventId }, data: { paidOut: true, payoutUtr: utr.trim() } }),
      payeeType === 'organizer'
        ? this.prisma.organizerLedgerTx.create({
            data: {
              organizerId: payeeId, type: 'withdrawal', amount: -payable, eventId, eventTitle: event.title,
              note: payable !== net
                ? `Payout for "${event.title}" (admin-initiated) — paid ₹${payable.toLocaleString('en-IN')} of the computed ₹${net.toLocaleString('en-IN')}; the ₹${(net - payable).toLocaleString('en-IN')} gap is rounding drift between per-booking and per-event commission rounding, not a shortfall`
                : `Payout for "${event.title}" (admin-initiated)`,
              paymentProfileId: profile.id, payoutBankLast4: profile.bankLast4, payoutAccountHolderName: profile.accountHolderName, payoutIfsc: profile.ifsc,
              withdrawalPaidOut: true, withdrawalPaidUtr: utr.trim(), withdrawalStatus: 'complete',
            },
          })
        : this.prisma.venueLedgerTx.create({
            data: {
              venueId: payeeId, type: 'withdrawal', amount: -payable, eventId, eventTitle: event.title,
              note: payable !== net
                ? `Payout for "${event.title}" (admin-initiated) — paid ₹${payable.toLocaleString('en-IN')} of the computed ₹${net.toLocaleString('en-IN')}; the ₹${(net - payable).toLocaleString('en-IN')} gap is rounding drift between per-booking and per-event commission rounding, not a shortfall`
                : `Payout for "${event.title}" (admin-initiated)`,
              paymentProfileId: profile.id, payoutBankLast4: profile.bankLast4, payoutAccountHolderName: profile.accountHolderName, payoutIfsc: profile.ifsc,
              withdrawalPaidOut: true, withdrawalPaidUtr: utr.trim(), withdrawalStatus: 'complete',
            },
          }),
    ]);
    await this.prisma.payoutStatusEvent.create({
      data: { payeeType, payeeId, ledgerTxId: ledgerTx.id, status: 'complete', utr: utr.trim(), staffEmail },
    });

    // A real tax invoice for Prebooze's own commission on this event — one
    // consolidated document at settlement time (not per-booking; an event
    // can have hundreds of bookings, and this is the moment the commission
    // "transaction" with this payee is actually considered final), same
    // real-document requirement as every other GST-bearing charge on this
    // platform already gets (booking fees, Marketing, Featured). The
    // underlying GST liability itself is already recognized per-booking in
    // BookingsService (same moment 'Ticket commission' income is posted) —
    // this is purely the paper trail, not a second tax event.
    if (breakdown.commissionGst.gstAmount > 0) {
      const user = await this.payeeUser(payeeType, payeeId);
      if (user) {
        await this.invoices.create({
          type: 'commission', refId: eventId, role: payeeType,
          payerName: user.name, payerEmail: user.email, payerPhone: user.phone,
          payerBrand: event.organizer?.brandName ?? event.venue?.name, payerGstin: profile.gstin, payerPan: profile.pan,
          description: `Prebooze platform commission — "${event.title}"`,
          subtotal: commissionAmt, gstPct: breakdown.commissionGst.gstPct, gstAmount: breakdown.commissionGst.gstAmount, igstAmount: breakdown.commissionGst.igstAmount,
          total: commissionAmt + breakdown.commissionGst.gstAmount,
        }).catch(() => {});
      }
    }

    await this.notifications.notify('💸', `Payout marked paid — "${event.title}" · ${utr.trim()}`, '/admin/payments');
    return updated;
  }

  /** Organizers AND venues can both self-serve withdraw their ledger balance
   * any time, for any amount, capped at what they've actually earned (see
   * OrganizerService.withdraw / VenueService.withdraw) — an instant debit
   * with no approval step. Until 2026-09-06 there was zero admin visibility
   * into either; until this 2026-09-17 fix, venue withdrawals specifically
   * still had none — this method only ever queried OrganizerLedgerTx, so a
   * venue that self-withdrew simply never showed up anywhere in admin at
   * all. Now merges both ledgers, newest first, each row carrying the
   * bank-details snapshot from whichever PaymentProfile/VenuePaymentProfile
   * was default at the moment they withdrew (stays accurate even if they
   * later change their default profile). `amount` is stored negative (a
   * debit); returned positive here since admin only ever wants to see "how
   * much did they take out." */
  async withdrawalRequests() {
    const [orgRows, venueRows] = await Promise.all([
      this.prisma.organizerLedgerTx.findMany({
        where: { type: 'withdrawal' },
        select: {
          id: true, organizerId: true, amount: true, createdAt: true,
          payoutBankLast4: true, payoutAccountHolderName: true, payoutIfsc: true,
          withdrawalStatus: true, withdrawalRejectedReason: true, withdrawalRejectionResolved: true, withdrawalPaidUtr: true,
          organizer: { select: { brandName: true } },
        },
      }),
      this.prisma.venueLedgerTx.findMany({
        where: { type: 'withdrawal' },
        select: {
          id: true, venueId: true, amount: true, createdAt: true,
          payoutBankLast4: true, payoutAccountHolderName: true, payoutIfsc: true,
          withdrawalStatus: true, withdrawalRejectedReason: true, withdrawalRejectionResolved: true, withdrawalPaidUtr: true,
          venue: { select: { name: true } },
        },
      }),
    ]);
    const rows = [
      ...orgRows.map((r) => ({
        id: r.id, payeeType: 'organizer' as const, payeeId: r.organizerId, payeeName: r.organizer?.brandName ?? '—',
        amount: Math.abs(r.amount), status: r.withdrawalStatus, rejectedReason: r.withdrawalRejectedReason, rejectionResolved: r.withdrawalRejectionResolved, utr: r.withdrawalPaidUtr,
        bankLast4: r.payoutBankLast4, accountHolderName: r.payoutAccountHolderName, ifsc: r.payoutIfsc, createdAt: r.createdAt,
      })),
      ...venueRows.map((r) => ({
        id: r.id, payeeType: 'venue' as const, payeeId: r.venueId, payeeName: r.venue?.name ?? '—',
        amount: Math.abs(r.amount), status: r.withdrawalStatus, rejectedReason: r.withdrawalRejectedReason, rejectionResolved: r.withdrawalRejectionResolved, utr: r.withdrawalPaidUtr,
        bankLast4: r.payoutBankLast4, accountHolderName: r.payoutAccountHolderName, ifsc: r.payoutIfsc, createdAt: r.createdAt,
      })),
    ];
    return rows.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  /** Advances one self-serve withdrawal request through the real pipeline —
   * requested → received → initiated → processed → complete — or rejects it
   * outright (2026-09-18, replacing the old binary markWithdrawalPaid).
   * Forward-only: each call must name a status strictly later than the
   * row's current one, so staff can't accidentally un-do progress, but MAY
   * skip stages (e.g. requested straight to complete) for a small team that
   * doesn't need every intermediate step tracked on every request.
   * Rejecting is allowed from any non-terminal status and requires a real
   * reason — the payee sees it verbatim — and reverses the original debit
   * with a new positive ledger row rather than deleting anything, so the
   * ledger stays a real append-only record and the balance is exactly
   * right afterwards (nothing is ever just silently dropped). */
  async advanceWithdrawal(payeeType: 'organizer' | 'venue', id: string, next: { status: string; utr?: string; reason?: string }, staffEmail: string) {
    if (payeeType === 'organizer') {
      const row = await this.prisma.organizerLedgerTx.findUnique({ where: { id } });
      if (!row || row.type !== 'withdrawal') throw new BadRequestException('Withdrawal request not found');
      return this.advance(row, payeeType, row.organizerId, next, staffEmail,
        (data) => this.prisma.organizerLedgerTx.update({ where: { id }, data }),
        (amount, note) => this.prisma.organizerLedgerTx.create({ data: { organizerId: row.organizerId, type: 'withdrawal_reversal', amount, eventId: row.eventId, eventTitle: row.eventTitle, note } }),
      );
    }
    const row = await this.prisma.venueLedgerTx.findUnique({ where: { id } });
    if (!row || row.type !== 'withdrawal') throw new BadRequestException('Withdrawal request not found');
    return this.advance(row, payeeType, row.venueId, next, staffEmail,
      (data) => this.prisma.venueLedgerTx.update({ where: { id }, data }),
      (amount, note) => this.prisma.venueLedgerTx.create({ data: { venueId: row.venueId, type: 'withdrawal_reversal', amount, eventId: row.eventId, eventTitle: row.eventTitle, note } }),
    );
  }

  /** Shared transition logic for advanceWithdrawal, generic over which
   * ledger table `row` came from via the two closures — organizerId/venueId
   * live on different columns so the create/update calls can't be unified
   * any more directly than this without losing Prisma's own type-checking. */
  private async advance(
    row: { id: string; amount: number; withdrawalStatus: string },
    payeeType: 'organizer' | 'venue',
    payeeId: string,
    next: { status: string; utr?: string; reason?: string },
    staffEmail: string,
    update: (data: { withdrawalStatus: string; withdrawalPaidOut?: boolean; withdrawalPaidUtr?: string; withdrawalRejectedReason?: string }) => Promise<unknown>,
    createReversal: (amount: number, note: string) => Promise<unknown>,
  ) {
    if (row.withdrawalStatus === 'complete') throw new BadRequestException('This request is already complete');
    if (row.withdrawalStatus === 'rejected') throw new BadRequestException('This request was already rejected');
    const amount = Math.abs(row.amount);

    if (next.status === 'rejected') {
      const reason = next.reason?.trim();
      if (!reason) throw new BadRequestException('Enter a reason so the payee knows what happened');
      await Promise.all([
        update({ withdrawalStatus: 'rejected', withdrawalRejectedReason: reason }),
        createReversal(amount, `Withdrawal request rejected — reversed: ${reason}`),
      ]);
      await this.prisma.payoutStatusEvent.create({ data: { payeeType, payeeId, ledgerTxId: row.id, status: 'rejected', reason, staffEmail } });
      const user = await this.payeeUser(payeeType, payeeId);
      if (user) await this.email.sendTemplate(user.email, 'payout_rejected', { name: user.name, amount: money(amount), reason, role: payeeType }).catch(() => {});
      await this.notifications.notify('❌', `Withdrawal request rejected — ₹${amount.toLocaleString('en-IN')} (${reason})`, '/admin/payments');
      return { ok: true };
    }

    const currentIdx = PIPELINE_ORDER.indexOf(row.withdrawalStatus as PipelineStatus);
    const nextIdx = PIPELINE_ORDER.indexOf(next.status as PipelineStatus);
    if (nextIdx === -1 || nextIdx <= currentIdx) throw new BadRequestException('Invalid status — must move forward in the pipeline');

    if (next.status === 'complete') {
      const utr = next.utr?.trim();
      if (!utr) throw new BadRequestException('Enter the real UTR / transaction reference for this transfer');
      await update({ withdrawalStatus: 'complete', withdrawalPaidOut: true, withdrawalPaidUtr: utr });
      await this.prisma.payoutStatusEvent.create({ data: { payeeType, payeeId, ledgerTxId: row.id, status: 'complete', utr, staffEmail } });
      const user = await this.payeeUser(payeeType, payeeId);
      if (user) await this.email.sendTemplate(user.email, 'payout_processed', { name: user.name, amount: money(amount), role: payeeType }).catch(() => {});
      await this.notifications.notify('💸', `Withdrawal marked complete — ₹${amount.toLocaleString('en-IN')} · ${utr}`, '/admin/payments');
      await this.reconcilePaidEvents(payeeType, payeeId, utr);
      return { ok: true };
    }

    // received / initiated / processed — pure status bookkeeping, no money
    // movement and no notification (the payee already got a 'requested'
    // email; the next one they get is 'complete' or 'rejected').
    await update({ withdrawalStatus: next.status });
    await this.prisma.payoutStatusEvent.create({ data: { payeeType, payeeId, ledgerTxId: row.id, status: next.status, staffEmail } });
    return { ok: true };
  }

  /** Real gap found 2026-10-05 — a self-serve withdrawal isn't tied to any
   * specific event (an organizer/venue can draw down their combined
   * balance across several events in one request), so completing one never
   * had any way to tell markPaid's separate event-level flow that money
   * for a given event had, in fact, already gone out. Events sat forever
   * showing "not paid" with "Mark paid…" permanently disabled (payeeBalance
   * stays 0 — it was reserved at REQUEST time, completing doesn't change
   * it) even once the real transfer had genuinely happened, which read as
   * stuck/broken to staff. Runs after every real 'complete' transition:
   * walks this payee's unpaid events oldest-first, and marks any whose net
   * is now fully covered by their all-time total of COMPLETED withdrawals
   * (not just this one — covers the same "draws spanning multiple events"
   * case the Royal Flush/Hum Tum & Hangover investigation surfaced).
   * Deliberately conservative: only marks an event paid once its full net
   * fits under what's actually been sent, never partially / never guesses
   * which specific event a given withdrawal "was for". `utr` is the real
   * reference from the self-serve request that was just completed — reused
   * on the reconciled event(s) directly instead of a placeholder string, so
   * admin sees the actual transfer reference, not just that one exists.
   *
   * Critical filter: `eventId: null`. markPaid() ALSO creates a
   * type:'withdrawal' row born already 'complete' (admin's own event-level
   * payout flow), but that row IS tied to the specific event it just paid
   * (eventId set) and that event's paidOut is already true from markPaid
   * itself — summing it in here too would double-count money that's
   * already spoken for against a different, already-settled event. Only a
   * genuine self-serve draw (OrganizerService.withdraw /
   * VenueService.withdraw) ever leaves eventId null. */
  private async reconcilePaidEvents(payeeType: 'organizer' | 'venue', payeeId: string, utr: string) {
    const completedAgg = payeeType === 'organizer'
      ? await this.prisma.organizerLedgerTx.aggregate({ where: { organizerId: payeeId, type: 'withdrawal', withdrawalStatus: 'complete', eventId: null }, _sum: { amount: true } })
      : await this.prisma.venueLedgerTx.aggregate({ where: { venueId: payeeId, type: 'withdrawal', withdrawalStatus: 'complete', eventId: null }, _sum: { amount: true } });
    const totalCompleted = Math.abs(completedAgg._sum.amount ?? 0);
    if (totalCompleted <= 0) return;

    const rows = await this.eventPayoutRows();
    const unpaid = rows
      .filter((r) => r.payeeType === payeeType && r.payeeId === payeeId && !r.paidOut)
      .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

    let cumulative = 0;
    const toMarkPaid: string[] = [];
    for (const r of unpaid) {
      cumulative += r.net;
      if (cumulative <= totalCompleted) toMarkPaid.push(r.id);
      else break; // oldest-first — once one event isn't fully covered, none further along the queue are either
    }
    if (toMarkPaid.length) {
      // Real caveat: when more than one self-serve withdrawal combines to
      // cover an event (or one withdrawal spans several events), this UTR
      // is just the one that happened to trigger reconciliation — not
      // necessarily the only transfer behind that event's money. Still far
      // more useful than a placeholder: the real Payout tracking section
      // below has the full withdrawal-by-withdrawal history if admin needs
      // the exact breakdown.
      await this.prisma.event.updateMany({ where: { id: { in: toMarkPaid } }, data: { paidOut: true, payoutUtr: utr } });
    }
  }

  /** Marks a rejected withdrawal request's underlying issue as actually
   * followed up on (2026-09-18) — deliberately separate from the rejection
   * itself: 'rejected' is the terminal ledger state (the money's already
   * back in the payee's balance, nothing more to do there), but staff still
   * need a real way to track whether anyone actually chased down WHY it was
   * rejected — bad bank details, a duplicate request, a compliance question
   * — rather than a reason sitting in history that nobody's checked back
   * on. `note` is optional context for how it was resolved (e.g. "organizer
   * updated their bank details, confirmed by phone"). */
  async resolveRejection(payeeType: 'organizer' | 'venue', id: string, note: string | undefined, staffEmail: string) {
    if (payeeType === 'organizer') {
      const row = await this.prisma.organizerLedgerTx.findUnique({ where: { id } });
      if (!row || row.type !== 'withdrawal') throw new BadRequestException('Withdrawal request not found');
      if (row.withdrawalStatus !== 'rejected') throw new BadRequestException('This request was never rejected');
      if (row.withdrawalRejectionResolved) throw new BadRequestException('Already marked resolved');
      await this.prisma.organizerLedgerTx.update({ where: { id }, data: { withdrawalRejectionResolved: true } });
      await this.prisma.payoutStatusEvent.create({ data: { payeeType, payeeId: row.organizerId, ledgerTxId: id, status: 'rejection_resolved', reason: note?.trim() || undefined, staffEmail } });
      return { ok: true };
    }
    const row = await this.prisma.venueLedgerTx.findUnique({ where: { id } });
    if (!row || row.type !== 'withdrawal') throw new BadRequestException('Withdrawal request not found');
    if (row.withdrawalStatus !== 'rejected') throw new BadRequestException('This request was never rejected');
    if (row.withdrawalRejectionResolved) throw new BadRequestException('Already marked resolved');
    await this.prisma.venueLedgerTx.update({ where: { id }, data: { withdrawalRejectionResolved: true } });
    await this.prisma.payoutStatusEvent.create({ data: { payeeType, payeeId: row.venueId, ledgerTxId: id, status: 'rejection_resolved', reason: note?.trim() || undefined, staffEmail } });
    return { ok: true };
  }

  /** Platform-wide view of the organizer→promoter revenue-share/per-head
   * money (real bank transfers happen entirely outside Prebooze — see
   * PromoterEventSettlement), across every event, not just one organizer's
   * — same computation OrganizerService.promoterPayouts does for its own
   * scoped view, just without the organizerId filter and with the
   * organizer's own brand name attached so admin can see who owes whom. */
  async promoterPayoutsAll() {
    const events = await this.prisma.event.findMany({
      select: { id: true, title: true, date: true, promoterConfig: true, organizer: { select: { brandName: true } }, venue: { select: { name: true } } },
    });
    const eventIds = events.map((e) => e.id);
    const eventById = new Map(events.map((e) => [e.id, e]));
    if (!eventIds.length) return [];

    const [arrivedGuests, bookings] = await Promise.all([
      this.prisma.promoterGuest.findMany({ where: { eventId: { in: eventIds }, arrived: true }, select: { eventId: true, promoterSlug: true } }),
      this.prisma.booking.findMany({ where: { eventId: { in: eventIds }, status: 'confirmed', promoterCommission: { gt: 0 } }, select: { eventId: true, promoterRef: true, promoterCommission: true } }),
    ]);

    const slugs = new Set<string>([...arrivedGuests.map((g) => g.promoterSlug), ...bookings.map((b) => b.promoterRef).filter((s): s is string => !!s)]);
    const promoters = await this.prisma.promoter.findMany({ where: { slug: { in: [...slugs] } }, select: { id: true, slug: true, name: true } });
    const promoterBySlug = new Map(promoters.map((p) => [p.slug, p]));

    const settlements = await this.prisma.promoterEventSettlement.findMany({
      where: { eventId: { in: eventIds }, promoterId: { in: promoters.map((p) => p.id) } },
    });
    const settlementByKey = new Map(settlements.map((s) => [`${s.eventId}::${s.promoterId}`, s]));

    const rows = new Map<string, { eventId: string; eventTitle: string; eventDate: Date; organizerBrand: string; promoterId: string; promoterName: string; perHead: number; commission: number }>();
    const ensure = (eventId: string, slug: string) => {
      const promoter = promoterBySlug.get(slug);
      if (!promoter) return null;
      const key = `${eventId}::${promoter.id}`;
      let row = rows.get(key);
      if (!row) {
        const event = eventById.get(eventId)!;
        row = { eventId, eventTitle: event.title, eventDate: event.date, organizerBrand: event.organizer?.brandName ?? event.venue?.name ?? '—', promoterId: promoter.id, promoterName: promoter.name, perHead: 0, commission: 0 };
        rows.set(key, row);
      }
      return row;
    };

    for (const g of arrivedGuests) {
      const cfg = eventById.get(g.eventId)?.promoterConfig as unknown as
        { enabled?: boolean; perHeadPayout?: boolean; perHeadAmount?: number; allowedPromoters?: string[]; guestListPromoters?: string[] } | null;
      const glp = cfg?.guestListPromoters ?? cfg?.allowedPromoters ?? [];
      if (!cfg?.enabled || !cfg.perHeadPayout || !glp.includes(g.promoterSlug)) continue;
      const row = ensure(g.eventId, g.promoterSlug);
      if (row) row.perHead += cfg.perHeadAmount ?? 0;
    }
    for (const b of bookings) {
      if (!b.promoterRef) continue;
      const row = ensure(b.eventId, b.promoterRef);
      if (row) row.commission += b.promoterCommission;
    }

    return [...rows.values()]
      .map((r) => ({ ...r, total: r.perHead + r.commission, status: settlementByKey.get(`${r.eventId}::${r.promoterId}`)?.status ?? 'pending' }))
      .sort((a, b) => b.eventDate.getTime() - a.eventDate.getTime());
  }

  /** Prebooze's OWN promoter-referral commission (2026-09-02) — a
   * completely separate money flow from promoterPayoutsAll() above (which
   * is entirely organizer-funded and self-attested). This one Prebooze
   * itself owes directly, so unlike the rest of this file it's grouped
   * per-promoter rather than per-event — a promoter can rack up small
   * amounts across many different organizers' events, and there's no
   * per-event settlement to track since there's no organizer in this loop
   * at all. */
  async platformCommissionDue() {
    const bookings = await this.prisma.booking.findMany({
      where: { status: 'confirmed', promoterPlatformCommission: { gt: 0 }, promoterPlatformCommissionPaidOut: false },
      select: { promoterRef: true, promoterPlatformCommission: true },
    });
    if (!bookings.length) return [];

    const slugs = [...new Set(bookings.map((b) => b.promoterRef).filter((s): s is string => !!s))];
    const promoters = await this.prisma.promoter.findMany({ where: { slug: { in: slugs } }, select: { id: true, slug: true, name: true } });
    const promoterBySlug = new Map(promoters.map((p) => [p.slug, p]));

    const totals = new Map<string, number>();
    for (const b of bookings) {
      if (!b.promoterRef || !promoterBySlug.has(b.promoterRef)) continue;
      totals.set(b.promoterRef, (totals.get(b.promoterRef) ?? 0) + b.promoterPlatformCommission);
    }

    return [...totals.entries()]
      .map(([slug, due]) => {
        const p = promoterBySlug.get(slug)!;
        return { promoterId: p.id, promoterName: p.name, due };
      })
      .sort((a, b) => b.due - a.due);
  }

  /** Marks every currently-unpaid confirmed booking's promoterPlatformCommission
   * for this promoter as paid at once — a batch action, since the amount
   * owed accumulates one small ticket sale at a time across many events, not
   * something staff would realistically pay out per-booking. No UTR field
   * to record here (same as PromoterEventSettlement's own status-only
   * tracking) — this is visibility + a paid/unpaid toggle, not a real bank
   * integration, matching every other payout register in this file. */
  async markPlatformCommissionPaid(promoterId: string) {
    const promoter = await this.prisma.promoter.findUnique({ where: { id: promoterId } });
    if (!promoter) throw new BadRequestException('Promoter not found');
    const { count } = await this.prisma.booking.updateMany({
      where: { promoterRef: promoter.slug, status: 'confirmed', promoterPlatformCommission: { gt: 0 }, promoterPlatformCommissionPaidOut: false },
      data: { promoterPlatformCommissionPaidOut: true },
    });
    return { ok: true, bookingsMarked: count };
  }
}
