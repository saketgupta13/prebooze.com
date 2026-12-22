import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../prisma.service';
import { PaymentsService } from './payments.service';
import { EmailService } from '../notifications/email';
import { money } from '../notifications/email-templates';
import { StaffAlertsService } from '../notifications/staff-alerts';
import { FeaturedService } from '../featured/featured.service';
import { MarketingService } from '../marketing/marketing.service';
import { BookingsService } from '../bookings/bookings.service';
import { LeadsService } from './leads.service';
import { NotificationsService } from './notifications.service';
import { CartsService } from './carts.service';
import { SettlementsService } from './settlements.service';
import { SocialService } from '../social/social.service';
import { PhonePeService } from '../payments/phonepe.service';
import { GuestNotificationsService } from '../notifications/guest-notifications';
import { BroadcastService } from './broadcast.service';
import { SalesAssignmentService } from './sales-assignment.service';

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Settings > Payouts > "Payout day" + "Auto payout" and Settings > Notifications
 * > "Weekly summary email" were previously stored/displayed only — nothing ever
 * read them. This is the scheduler that makes them real. Both run daily at
 * 08:00 server time and no-op unless their setting is actually on. */
@Injectable()
export class CronService {
  private readonly log = new Logger('Cron');

  constructor(
    private prisma: PrismaService,
    private payments: PaymentsService,
    private email: EmailService,
    private staffAlerts: StaffAlertsService,
    private featured: FeaturedService,
    private marketing: MarketingService,
    private bookings: BookingsService,
    private leads: LeadsService,
    private notifications: NotificationsService,
    private carts: CartsService,
    private settlements: SettlementsService,
    private social: SocialService,
    private phonepe: PhonePeService,
    private guestNotifications: GuestNotificationsService,
    private broadcast: BroadcastService,
    private salesAssignment: SalesAssignmentService,
  ) {}

  /** Payouts are never marked paid automatically — there's no real bank
   * integration behind PaymentsService.markPaid, so auto-processing used to
   * mean flipping paidOut and fabricating a UTR on a schedule, including for
   * events that hadn't happened yet. On the configured payout day this now
   * only pings staff with what's actually due (post-completion, per
   * PaymentsService.payoutsDue's own date gate) so a human pays it for real
   * and records the real UTR themselves via the admin panel. */
  /** Private-address events reveal their real address + map link to
   * confirmed guests ~3h before start, not upfront — see
   * BookingsService.sendDueEventLocations for the actual window/guard
   * logic. Hourly is frequent enough that no event's 3h window is ever
   * missed by more than an hour. */
  @Cron('0 * * * *')
  async eventLocationTick() {
    await this.bookings.sendDueEventLocations().catch((e) => this.log.error(`eventLocationTick failed: ${e.message}`));
  }

  @Cron('0 8 * * *')
  async autoPayoutTick() {
    const settings = await this.prisma.platformSettings.findUnique({ where: { id: 'main' } });
    if (!settings?.autoPayout) return;
    if (WEEKDAY_NAMES[new Date().getDay()] !== settings.payoutDay) return;

    try {
      const due = await this.payments.payoutsDue();
      // payoutsDue() now groups by payee and already excludes anyone with
      // nothing left to pay (due <= 0) — every row here is a real payee
      // still owed money, no separate `paidOut` filter needed any more.
      if (!due.rows.length) return;
      await this.staffAlerts.alert(
        `💸 ${due.rows.length} payout${due.rows.length === 1 ? '' : 's'} due today — ₹${Math.round(due.dueTotal).toLocaleString('en-IN')} total. Review and pay in /admin/payments.`,
      ).catch(() => {});
    } catch (err) {
      this.log.error(`Payout reminder failed: ${(err as Error).message}`);
    }
  }

  /** Every Monday — the setting itself has no day picker, so Monday is a
   * fixed choice (start-of-week summary), unlike the payout day above. */
  @Cron('0 8 * * 1')
  async weeklySummaryTick() {
    const settings = await this.prisma.platformSettings.findUnique({ where: { id: 'main' } });
    if (!settings?.weeklyEmail) return;

    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const [revenueAgg, bookingsCount, due, owners] = await Promise.all([
      this.prisma.booking.aggregate({
        where: { createdAt: { gte: since }, status: { in: ['confirmed', 'refund_requested', 'refunded'] } },
        _sum: { total: true },
      }),
      this.prisma.booking.count({ where: { createdAt: { gte: since } } }),
      this.payments.payoutsDue(),
      this.prisma.staff.findMany({ where: { roleName: 'Owner' } }),
    ]);

    const periodLabel = `${since.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} – ${new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`;
    for (const owner of owners) {
      await this.email
        .sendTemplate(owner.email, 'weekly_summary', {
          ownerName: owner.name,
          revenue: money(revenueAgg._sum.total ?? 0),
          bookings: String(bookingsCount),
          payoutsDue: money(due.dueTotal),
          periodLabel,
        })
        .catch(() => {});
    }
    this.log.log(`Weekly summary sent to ${owners.length} owner(s)`);
  }

  /** `Featured.status` never transitioned to 'expired' on its own — the
   * public catalog already hides an expired placement via a live
   * `expiresAt: { gt: new Date() }` filter regardless of `status`, but
   * admin's own Featured list reads `status` directly, so a lapsed
   * placement sat there reading "active" forever. Runs hourly since
   * `expiresAt` can fall at any time of day (event start times, not just
   * midnight), unlike the once-daily payout/summary jobs above. */
  @Cron('0 * * * *')
  async featuredExpiryTick() {
    const res = await this.prisma.featured.updateMany({
      where: { status: 'active', expiresAt: { lte: new Date() } },
      data: { status: 'expired' },
    });
    if (res.count) this.log.log(`Featured expiry: marked ${res.count} placement(s) expired`);
  }

  /** Same real gap, same fix, for marketing campaigns (2026-10-04) —
   * MarketingOrder.endDate is optional (admin can leave a campaign running
   * indefinitely), so this only ever touches rows where one was actually
   * set at activation time. The admin "Stop now" action already flips
   * status immediately on its own (MarketingService.adminStopCampaign) —
   * this tick only ever catches a campaign that was given an end date up
   * front and simply ran past it unattended. */
  @Cron('0 * * * *')
  async marketingExpiryTick() {
    const res = await this.prisma.marketingOrder.updateMany({
      where: { status: 'active', endDate: { lte: new Date() } },
      data: { status: 'expired' },
    });
    if (res.count) this.log.log(`Marketing expiry: marked ${res.count} campaign(s) expired`);
  }

  /** Proactive — the manual "Send renewal reminder" button (Expired tab)
   * only ever reaches placements that have *already* lapsed. This runs
   * daily and emails the owner while there's still time to renew, once per
   * placement (FeaturedService.remindExpiringSoon gates re-sends via
   * `expiryReminderSentAt`). */
  @Cron('0 9 * * *')
  async featuredExpiringSoonTick() {
    const { remindedCount } = await this.featured.remindExpiringSoon();
    if (remindedCount) this.log.log(`Featured expiring-soon: reminded ${remindedCount} owner(s)`);
  }

  /** Same shape as featuredExpiringSoonTick above, for hero banner / reel
   * marketing orders specifically (not Meta Ads — see
   * MarketingService.remindPlacementsExpiringSoon's own doc comment). */
  @Cron('0 9 * * *')
  async marketingPlacementsExpiringSoonTick() {
    const { remindedCount } = await this.marketing.remindPlacementsExpiringSoon();
    if (remindedCount) this.log.log(`Banner/reel marketing expiring-soon: reminded ${remindedCount} owner(s)`);
  }

  /** Daily — prompts guests with a real confirmed booking to review the
   * organizer once the event has actually finished (see
   * BookingsService.remindForReview for the exact 24-72h-after-end window
   * and the reviewReminderSentAt gate). */
  @Cron('0 11 * * *')
  async reviewRequestTick() {
    const { remindedCount } = await this.bookings.remindForReview();
    if (remindedCount) this.log.log(`Review request: reminded ${remindedCount} guest(s)`);
  }

  /** Daily nudge for organizer leads (see Lead/LeadActivity) whose follow-up
   * date has arrived and haven't moved to a terminal stage — one bell
   * notification per lead, then `followUpDone` so it doesn't repeat every
   * day until the date is changed or the stage moves on. */
  @Cron('0 9 * * *')
  async leadFollowUpTick() {
    const due = await this.leads.dueFollowUps();
    for (const lead of due) {
      await this.notifications.notify('📇', `Follow up with lead "${lead.name}" (${lead.source})`, '/admin/leads').catch(() => {});
      await this.prisma.lead.update({ where: { id: lead.id }, data: { followUpDone: true } }).catch(() => {});
    }
    if (due.length) this.log.log(`Lead follow-ups: notified for ${due.length} lead(s)`);
  }

  /** Every 5 minutes — frequent, unlike the once-daily ticks above, since
   * this is chasing a 30-minute-since-last-activity window (see
   * LeadsService.sendAutoNudges) rather than a fixed time of day; a lead
   * that goes quiet at any hour should get its nudge within a few minutes
   * of crossing that threshold, not wait for the next morning. */
  @Cron('*/5 * * * *')
  async leadAutoNudgeTick() {
    const { sent } = await this.leads.sendAutoNudges();
    if (sent) this.log.log(`Lead auto-nudge: WhatsApp reminder sent to ${sent} draft lead(s)`);
  }

  /** Every 5 minutes, same cadence as the lead nudge above and for the same
   * reason — chasing an 8-minute hold expiry (CartsService.sendAutoNudges),
   * not a fixed time of day. This is the single highest-leverage recovery
   * point in the booking funnel: a guest who verified OTP and held a
   * ticket but never paid is the closest thing to a sure conversion if
   * reminded quickly, versus every earlier funnel stage. */
  @Cron('*/5 * * * *')
  async cartAutoNudgeTick() {
    const { sent } = await this.carts.sendAutoNudges();
    if (sent) this.log.log(`Cart auto-nudge: WhatsApp+email reminder sent to ${sent} abandoned cart(s)`);
  }

  /** Sales-calling program — same cadence as the nudge tick above, but a
   * separate scan: assignment is a one-time stamp (see SalesAssignmentService's
   * own comment), not a repeating reminder, so it doesn't share the nudge's
   * dedup/supersede bookkeeping. */
  @Cron('*/5 * * * *')
  async salesCartAssignmentTick() {
    const n = await this.salesAssignment.assignUnassignedAbandonedCarts();
    if (n) this.log.log(`Sales-calling: assigned ${n} abandoned cart(s)`);
  }

  /** General customer-outreach queue — slower cadence than the cart tick
   * since there's no time-sensitive hold expiry to chase here, just "has
   * anyone unattributed shown up since the last pass". */
  @Cron('*/15 * * * *')
  async salesCustomerQueueTick() {
    const n = await this.salesAssignment.queueUnassignedCustomers();
    if (n) this.log.log(`Sales-calling: queued ${n} new customer(s)`);
  }

  /** Same 5-min cadence as the other sales-calling ticks — a due callback
   * should notify its owner within a few minutes of coming due, not wait
   * for a slower sweep. */
  @Cron('*/5 * * * *')
  async salesCallbackReminderTick() {
    const n = await this.salesAssignment.sendDueCallbackReminders();
    if (n) this.log.log(`Sales-calling: sent ${n} callback reminder(s)`);
  }

  /** Every 10 minutes — a safety net for exactly the gap that caused a real
   * 2026-09-25 incident: a guest's PhonePe payment was confirmed COMPLETED
   * by PhonePe itself, but her booking was never created because the
   * webhook that's supposed to trigger BookingsService.reconcilePhonePePayment
   * never reached us (no trace of it in any log) — the cart just sat
   * `active` forever with real money already collected and no ticket ever
   * issued, undiscovered until a manual admin check days-worth of carts
   * later. Until now, reconciliation had exactly one path in: the webhook.
   * This sweep re-checks PhonePe's own order-status API directly for any
   * cart that's still sitting unpaid past a normal completion window,
   * calling the exact same reconcilePhonePePayment the webhook would have
   * — same idempotency (Booking.paymentId unique), same amount-mismatch
   * safety check, same staff-alert fallback when a booking genuinely can't
   * be auto-created (e.g. Checkout.tsx's pre-redirect snapshot also never
   * arrived — see apiFetch's keepalive fix, the other half of this same
   * incident's root cause). Bounded to carts under 24h old so a
   * permanently abandoned cart doesn't get checked (and staff isn't
   * re-alerted about a genuinely unrecoverable one) forever. */
  /** Every 5 minutes — fires a scheduled push broadcast (BroadcastService)
   * once its scheduledFor time has actually passed, same cadence as the
   * other near-real-time ticks above. */
  @Cron('*/5 * * * *')
  async broadcastTick() {
    const due = await this.broadcast.dueScheduled();
    for (const b of due) {
      await this.broadcast
        .sendNow(b.title, b.message, { audienceType: b.audienceType as 'city' | 'event' | 'follow', city: b.city || undefined, eventSlug: b.eventSlug || undefined, followeeKey: b.followeeKey || undefined }, b.id)
        .catch((e) => this.log.error(`broadcastTick failed for ${b.id}: ${e.message}`));
    }
    if (due.length) this.log.log(`Broadcast tick: sent ${due.length} scheduled push(es)`);
  }

  @Cron('*/10 * * * *')
  async stuckPhonePePaymentTick() {
    const now = Date.now();
    const carts = await this.prisma.cart.findMany({
      where: {
        status: 'active',
        phonepeMerchantOrderId: { not: null },
        createdAt: { lt: new Date(now - 5 * 60 * 1000), gt: new Date(now - 24 * 60 * 60 * 1000) },
      },
    });
    let recovered = 0;
    for (const cart of carts) {
      const status = await this.phonepe.getOrderStatus(cart.phonepeMerchantOrderId!).catch(() => null);
      if (status?.state !== 'COMPLETED') continue;
      const already = await this.prisma.booking.findFirst({ where: { paymentId: cart.phonepeMerchantOrderId! } });
      if (already) continue; // reconciled by something else between the query above and now
      await this.bookings.reconcilePhonePePayment(cart.phonepeMerchantOrderId!, status.amount);
      recovered++;
    }
    if (recovered) this.log.log(`Stuck-PhonePe-payment sweep: attempted recovery on ${recovered} cart(s) PhonePe confirms were actually paid`);
  }

  /** Daily — real 2026-08-28 finding: booking #TKT-99421's real Razorpay
   * refund failed on 2026-08-14, staffAlerts.alert() fired exactly once at
   * that moment, and it sat completely unresolved for two weeks — the
   * guest was never actually paid back, and nobody noticed because a
   * single WhatsApp ping is trivial to miss and nothing ever reminded
   * anyone again. This re-surfaces every booking whose refundFailedAt is
   * still set, every day, with a day-count that makes it harder to ignore
   * the longer it sits — both a persistent admin bell notification per
   * booking and a daily WhatsApp nag, until BookingsService.retryRefund
   * actually clears it. */
  @Cron('0 9 * * *')
  async stuckRefundTick() {
    const stuck = await this.prisma.booking.findMany({ where: { refundFailedAt: { not: null } } });
    for (const b of stuck) {
      const days = Math.floor((Date.now() - b.refundFailedAt!.getTime()) / (24 * 60 * 60 * 1000));
      await this.notifications
        .notify('⚠', `Refund still stuck for ${days} day${days === 1 ? '' : 's'} — booking ${b.id} (₹${b.total}) — retry in Booking detail`, `/admin/bookings/${encodeURIComponent(b.id)}`)
        .catch(() => {});
    }
    if (stuck.length) {
      await this.staffAlerts
        .alert(`⚠ ${stuck.length} refund${stuck.length === 1 ? '' : 's'} still stuck and unresolved (real money not yet back with the guest) — check the admin bell for which ones.`)
        .catch(() => {});
      this.log.warn(`Stuck refund tick: ${stuck.length} still unresolved`);
    }
  }

  /** Daily — settlements only ever get added, never edited, and the account
   * settles every few days to a week+ (not a fixed schedule), so daily is
   * plenty frequent without hammering Razorpay's API for no reason. */
  @Cron('0 10 * * *')
  async settlementSyncTick() {
    const { synced, items } = await this.settlements.sync();
    if (synced || items) this.log.log(`Settlement sync: ${synced} settlement(s), ${items} recon item(s)`);
  }

  /** Daily — corrects the "Razorpay commission" ledger estimate to the real
   * per-payment fee once Razorpay's finalized it (see BookingsService.
   * reconcileRazorpayFees's own doc comment for why this can't just happen
   * at sale time). */
  @Cron('0 10 * * *')
  async razorpayFeeReconcileTick() {
    const { reconciled } = await this.bookings.reconcileRazorpayFees();
    if (reconciled) this.log.log(`Razorpay fee reconcile: ${reconciled} booking(s)`);
  }

  /** Weekly (Monday, same day as the owner summary, offset 30 min later to
   * avoid the two competing for DB connections at the exact same tick) — a
   * digest of new followers picked up in the last 7 days, one email per
   * account that actually has a real email on file. See SocialService.
   * sendFollowerDigest's own doc comment for why this is a digest and not
   * one email per follow. */
  @Cron('30 8 * * 1')
  async followerDigestTick() {
    const { sent } = await this.social.sendFollowerDigest();
    if (sent) this.log.log(`Follower digest: sent to ${sent} account(s)`);
  }

  /** Every 15 minutes — a real conversion nudge for exactly the guests
   * who've already signalled intent (wishlisted) but haven't booked yet:
   * push them once an upcoming event's combined tier inventory drops below
   * a low-stock threshold. Not every tick — Event.lowStockNotifiedAt dedupes
   * so this fires exactly once per event, the first tick that finds it
   * genuinely low (never re-fires on every subsequent tick). Skips events
   * already fully sold out (remaining 0) — that's a different, less
   * actionable message ("sold out" vs "almost sold out") this doesn't send
   * today. 15 min, not 5 like the cart/lead nudges above, because this is
   * scanning every upcoming approved event's tier sums, not a narrow
   * recently-changed set — cheap enough at today's event volume but no
   * reason to run it as often as a genuinely time-critical recovery flow. */
  @Cron('*/15 * * * *')
  async lowStockWishlistTick() {
    const LOW_STOCK_THRESHOLD = 15;
    const events = await this.prisma.event.findMany({
      where: { status: 'approved', date: { gt: new Date() }, lowStockNotifiedAt: null },
      include: { tiers: true },
    });
    let notified = 0;
    for (const event of events) {
      const remaining = event.tiers.reduce((sum, t) => sum + Math.max(0, t.quantity - t.sold), 0);
      if (remaining === 0 || remaining > LOW_STOCK_THRESHOLD) continue;
      // Event has no direct wishlists relation (EventWishlist only relates
      // back to User) — queried separately rather than added just for this.
      const wishlisters = await this.prisma.eventWishlist.findMany({ where: { eventId: event.id }, select: { userId: true } });
      if (wishlisters.length === 0) continue;
      await Promise.all(
        wishlisters.map((w) =>
          this.guestNotifications
            .notify(w.userId, 'ticket', `Only ${remaining} spot${remaining === 1 ? '' : 's'} left for "${event.title}" — you wishlisted this one`, event.slug)
            .catch(() => {}),
        ),
      );
      await this.prisma.event.update({ where: { id: event.id }, data: { lowStockNotifiedAt: new Date() } });
      notified += wishlisters.length;
    }
    if (notified) this.log.log(`Low-stock wishlist tick: notified ${notified} guest(s) across ${events.length} event(s) checked`);
  }
}
