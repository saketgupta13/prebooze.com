import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma.service';

// Was a hardcoded 6-10%→1%/else→0.5% constant — now real Settings fields
// (PlatformSettings.salesIncentive{Low,High}Rate/salesIncentiveBracket{Low,High})
// so the rate/bracket can change without a code deploy. Defaults match the
// original agreed rule (Saket, 2026-12-22) exactly.
interface IncentiveRateConfig { lowRate: number; highRate: number; bracketLow: number; bracketHigh: number }
function incentiveRateFor(eventCommissionPct: number | null, cfg: IncentiveRateConfig): number {
  const pct = eventCommissionPct ?? 0;
  return pct >= cfg.bracketLow && pct <= cfg.bracketHigh ? cfg.highRate : cfg.lowRate;
}

function monthStart(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}
function monthEnd(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
}

/**
 * Real-money incentive math for the sales-calling program — see Staff.
 * incentiveMonthlyTarget and SalesIncentiveLedger's own schema comments for
 * the agreed rule (50 bookings/month bar, then 0.5%/1% of Prebooze's own
 * commission on everything after that, rate per-booking depending on that
 * booking's event's commission bracket). Always computed live off current
 * `confirmed`-status bookings for a month that hasn't been paid out yet —
 * a refund drops out automatically. Once SalesIncentiveLedger.paidOut is
 * set for that (staff, month), the frozen row is returned instead, so a
 * later refund can never retroactively shrink money already handed over.
 */
@Injectable()
export class SalesIncentiveService {
  constructor(private prisma: PrismaService) {}

  private async rateConfig(): Promise<IncentiveRateConfig> {
    const s = await this.prisma.platformSettings.findUnique({ where: { id: 'main' } });
    return {
      lowRate: s?.salesIncentiveLowRate ?? 0.005,
      highRate: s?.salesIncentiveHighRate ?? 0.01,
      bracketLow: s?.salesIncentiveBracketLow ?? 6,
      bracketHigh: s?.salesIncentiveBracketHigh ?? 10,
    };
  }

  /** The actual figures for one (staffId, month) — month as any Date
   * within that calendar month, UTC. */
  async computeForMonth(staffId: string, monthRef: Date) {
    const existing = await this.prisma.salesIncentiveLedger.findUnique({ where: { staffId_month: { staffId, month: monthStart(monthRef) } } });
    if (existing?.paidOut) return existing;

    const staff = await this.prisma.staff.findUnique({ where: { id: staffId }, select: { incentiveMonthlyTarget: true } });
    if (!staff) throw new NotFoundException('Staff not found');
    const cfg = await this.rateConfig();

    // Paid bookings only — a free guest-list entry (subtotal 0) never
    // counts toward the target or the income base (Saket's explicit call,
    // 2026-12-22): this program pays on real ticket revenue, not on free
    // list adds.
    const bookings = await this.prisma.booking.findMany({
      where: { salesAttributedToId: staffId, status: 'confirmed', subtotal: { gt: 0 }, createdAt: { gte: monthStart(monthRef), lt: monthEnd(monthRef) } },
      select: { commission: true, event: { select: { commission: true } } },
      orderBy: { createdAt: 'asc' },
    });

    const target = staff.incentiveMonthlyTarget;
    const withinTarget = bookings.slice(0, target); // bookings #1..target — just the qualifying bar, no incentive
    const eligible = bookings.slice(target); // bookings #(target+1).. — these actually earn the 0.5%/1%
    const incomeBeforeTarget = withinTarget.reduce((sum, b) => sum + b.commission, 0);
    const incomeBase = eligible.reduce((sum, b) => sum + b.commission, 0);
    const incentiveAmount = Math.round(
      eligible.reduce((sum, b) => sum + b.commission * incentiveRateFor(b.event.commission, cfg), 0),
    );

    return {
      staffId,
      month: monthStart(monthRef),
      qualifyingBookings: bookings.length,
      targetAtComputation: target,
      incomeBeforeTarget,
      incomeBase,
      incentiveAmount,
      paidOut: false,
      paidUtr: null as string | null,
      paidAt: null as Date | null,
    };
  }

  /** Month-wise booking list for the Sales Manager dashboard — every paid,
   * confirmed booking attributed to this staffer that month, flagged with
   * whether it fell within the target (no incentive) or after it (the
   * ones actually earning 0.5%/1%), so the manager can see exactly which
   * bookings make up the numbers above rather than trusting a sum blind. */
  async bookingsForMonth(staffId: string, monthRef: Date) {
    const staff = await this.prisma.staff.findUnique({ where: { id: staffId }, select: { incentiveMonthlyTarget: true } });
    if (!staff) throw new NotFoundException('Staff not found');
    const cfg = await this.rateConfig();

    const bookings = await this.prisma.booking.findMany({
      where: { salesAttributedToId: staffId, status: 'confirmed', subtotal: { gt: 0 }, createdAt: { gte: monthStart(monthRef), lt: monthEnd(monthRef) } },
      select: {
        id: true, createdAt: true, total: true, commission: true, mainGuest: true, whatsapp: true,
        event: { select: { title: true, commission: true } },
      },
      orderBy: { createdAt: 'asc' },
    });

    return bookings.map((b, i) => ({
      ...b,
      eligible: i >= staff.incentiveMonthlyTarget,
      incentiveRate: i >= staff.incentiveMonthlyTarget ? incentiveRateFor(b.event.commission, cfg) : 0,
    }));
  }

  /** The signed-in Sales Person's own self-view — "38/50 this month, 12 to
   * go" (Saket's self-progress-nudge ask, 2026-12-22). Same figures the
   * manager dashboard shows for this person, just reachable without the
   * module's 'approve' bit a Sales Person doesn't have. */
  async myProgress(staffId: string) {
    return this.computeForMonth(staffId, new Date());
  }

  /** Every Sales Person's current-month figures — the Sales Manager
   * dashboard's incentive row. */
  async computeAllForMonth(monthRef: Date) {
    const staff = await this.prisma.staff.findMany({ where: { roleName: 'Sales Person' }, select: { id: true, name: true } });
    return Promise.all(staff.map(async (s) => ({ ...(await this.computeForMonth(s.id, monthRef)), name: s.name })));
  }

  /** Finance/Admin's payout register — persists the just-computed figures
   * and marks them paid, in one step; a month can only be paid once
   * (re-marking an already-paid month would silently let its frozen
   * numbers drift if the caller passed different ones). */
  async markPaid(staffId: string, monthRef: Date, utr: string) {
    const month = monthStart(monthRef);
    const existing = await this.prisma.salesIncentiveLedger.findUnique({ where: { staffId_month: { staffId, month } } });
    if (existing?.paidOut) throw new BadRequestException('This month has already been paid out');

    const computed = await this.computeForMonth(staffId, monthRef);
    return this.prisma.salesIncentiveLedger.upsert({
      where: { staffId_month: { staffId, month } },
      create: { staffId, month, qualifyingBookings: computed.qualifyingBookings, targetAtComputation: computed.targetAtComputation, incomeBase: computed.incomeBase, incentiveAmount: computed.incentiveAmount, paidOut: true, paidUtr: utr, paidAt: new Date() },
      update: { qualifyingBookings: computed.qualifyingBookings, targetAtComputation: computed.targetAtComputation, incomeBase: computed.incomeBase, incentiveAmount: computed.incentiveAmount, paidOut: true, paidUtr: utr, paidAt: new Date() },
    });
  }

  /** Finance's register view — every month that's ever been paid, plus
   * (if asked) the current month's live-computed-but-unpaid figures for
   * every Sales Person, so Finance can see what's coming due without
   * waiting for month-end. */
  async payoutRegister() {
    const paid = await this.prisma.salesIncentiveLedger.findMany({
      where: { paidOut: true },
      include: { staff: { select: { name: true } } },
      orderBy: [{ month: 'desc' }, { staff: { name: 'asc' } }],
    });
    const current = await this.computeAllForMonth(new Date());
    return { paid, currentMonth: current.filter((c) => !c.paidOut) };
  }
}
