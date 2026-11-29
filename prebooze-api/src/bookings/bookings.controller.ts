import { Body, Controller, Get, Param, Post, Query, Req, Res, UseGuards, Redirect } from '@nestjs/common';
import type { Response } from 'express';
import { BookingsService } from './bookings.service';
import { JwtAuthGuard } from '../auth/jwt.guard';
import type { CreateBookingInput } from './bookings.service';
import { StaffAuthGuard } from '../admin/staff-auth.guard';
import { PermissionGuard } from '../admin/permission.guard';
import { RequirePermission } from '../admin/permission.decorator';

type AuthedReq = { user: { sub: string }; headers?: { 'x-client-platform'?: string } };
// Same shape TrackController uses for IP/UA — nginx sets X-Forwarded-For to
// the real visitor IP (see deploy config), socket.remoteAddress is only a
// local/direct-dev fallback.
type AuthedReqWithMeta = AuthedReq & {
  headers: { 'user-agent'?: string; 'x-forwarded-for'?: string; 'x-client-platform'?: string };
  socket?: { remoteAddress?: string };
};

// prebooze-guest's apiFetch sends this on every request (see its client.ts);
// the website sends nothing, which is exactly what should fall back to
// 'web' — needed for Coupon.platformRestriction (see its schema comment).
function platformOf(req: AuthedReq): 'app' | 'web' {
  return req.headers?.['x-client-platform'] === 'app' ? 'app' : 'web';
}

@Controller()
export class BookingsController {
  constructor(private bookings: BookingsService) {}

  /** Short redirect a guest's WhatsApp actually links to — see
   * BookingsService.offlinePaymentLinkRedirect for why this exists
   * (PhonePe's own URL is a ~600-char signed token). Public, no auth. */
  @Get('pay/go/:holdId')
  @Redirect()
  async offlinePaymentLinkRedirect(@Param('holdId') holdId: string) {
    return { url: await this.bookings.offlinePaymentLinkRedirect(holdId), statusCode: 302 };
  }

  /** Polled by the public /pay/complete page — see BookingsService.
   * offlinePaymentLinkStatus for why this exists (that page used to
   * unconditionally claim success). Public, no auth — same reasoning as
   * the redirect above. */
  @Get('pay/status/:holdId')
  async offlinePaymentLinkStatus(@Param('holdId') holdId: string) {
    return { status: await this.bookings.offlinePaymentLinkStatus(holdId) };
  }

  /** Public ticket view an offline booking's WhatsApp confirmation links to
   * — see BookingsService.ticketView. No auth; the qrToken itself is the
   * access credential. */
  @Get('bookings/ticket-view/:token')
  ticketView(@Param('token') token: string) {
    return this.bookings.ticketView(token);
  }

  /** Same no-auth, qrToken-as-credential model as ticketView above — the
   * real PDF file every "Download ticket" button downloads now, generated
   * on demand rather than re-serving a previously-emailed copy (not every
   * booking has one). */
  @Get('bookings/ticket-pdf/:token')
  async ticketPdf(@Param('token') token: string, @Res() res: Response) {
    const { filename, buffer } = await this.bookings.ticketPdf(token);
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Length': buffer.length,
    });
    res.send(buffer);
  }

  @Post('bookings/hold')
  @UseGuards(JwtAuthGuard)
  hold(@Req() req: AuthedReq, @Body() body: { eventId: string; qty: Record<string, number> }) {
    return this.bookings.createHold(req.user.sub, body.eventId, body.qty);
  }

  @Get('bookings/coupons')
  @UseGuards(JwtAuthGuard)
  availableCoupons(@Req() req: AuthedReq, @Query('eventId') eventId: string) {
    return this.bookings.availableCoupons(req.user.sub, eventId, platformOf(req));
  }

  /** Call before showing the Razorpay checkout widget — returns final pricing
   * (post-coupon, post-wallet-credit) plus a Razorpay order id to pay against. */
  @Post('bookings/quote')
  @UseGuards(JwtAuthGuard)
  quote(@Req() req: AuthedReq, @Body() body: { holdId: string; couponCode?: string; walletCredit?: number; promoterRef?: string; returnUrl?: string }) {
    return this.bookings.quote(req.user.sub, body.holdId, body.couponCode, body.walletCredit, body.promoterRef, body.returnUrl, undefined, platformOf(req));
  }

  /** Called right before the Razorpay checkout widget opens — snapshots the
   * attendee-details form onto the cart so a payment that captures without
   * the guest's browser ever coming back can still be turned into a real
   * booking (see BookingsService.reconcilePayment). Fire-and-forget on the
   * frontend; never blocks or fails the real payment. */
  @Post('bookings/prepare')
  @UseGuards(JwtAuthGuard)
  prepare(@Req() req: AuthedReq, @Body() body: Parameters<BookingsService['prepare']>[1]) {
    return this.bookings.prepare(req.user.sub, { ...body, platform: platformOf(req) });
  }

  /** Checkout's PhonePe-return page calls this when sessionStorage (where
   * the attendee-details form was stashed pre-redirect) comes back empty —
   * see BookingsService.pendingOrder's doc comment for the full gap this
   * closes. */
  @Get('bookings/pending-order/:holdId')
  @UseGuards(JwtAuthGuard)
  pendingOrder(@Req() req: AuthedReq, @Param('holdId') holdId: string) {
    return this.bookings.pendingOrder(req.user.sub, holdId);
  }

  @Post('bookings')
  @UseGuards(JwtAuthGuard)
  create(@Req() req: AuthedReqWithMeta, @Body() body: CreateBookingInput) {
    const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress;
    return this.bookings.create(req.user.sub, { ...body, platform: platformOf(req) }, { ip, userAgent: req.headers['user-agent'] });
  }

  @Get('bookings')
  @UseGuards(JwtAuthGuard)
  list(@Req() req: AuthedReq) {
    return this.bookings.list(req.user.sub);
  }

  @Post('bookings/:id/cancel')
  @UseGuards(JwtAuthGuard)
  cancel(@Req() req: AuthedReq, @Param('id') id: string, @Body('refundTo') refundTo: 'wallet' | 'source') {
    return this.bookings.cancel(req.user.sub, decodeURIComponent(id), refundTo);
  }

  @Post('bookings/:id/resend')
  @UseGuards(JwtAuthGuard)
  resend(@Req() req: AuthedReq, @Param('id') id: string) {
    return this.bookings.resend(req.user.sub, decodeURIComponent(id));
  }

  @Post('bookings/check-in')
  @UseGuards(JwtAuthGuard)
  checkIn(@Req() req: AuthedReq, @Body('token') token: string, @Body('eventId') eventId?: string) {
    return this.bookings.checkIn(token, req.user.sub, eventId);
  }

  @Post('events/:id/waitlist')
  @UseGuards(JwtAuthGuard)
  joinWaitlist(@Req() req: AuthedReq, @Param('id') id: string) {
    return this.bookings.joinWaitlist(req.user.sub, id);
  }

  /** Public — the event page shows the waiting count even to logged-out guests. */
  @Get('events/:id/waitlist')
  waitlist(@Param('id') id: string) {
    return this.bookings.waitlist(id);
  }
}

@Controller('admin/bookings')
@UseGuards(StaffAuthGuard, PermissionGuard)
export class AdminBookingsController {
  constructor(private bookings: BookingsService) {}

  @Get()
  @RequirePermission('Bookings', 'view')
  list(@Query('status') status?: string, @Query('userId') userId?: string) {
    return this.bookings.adminList(status, userId);
  }

  @Post()
  @RequirePermission('Bookings', 'edit')
  create(@Body() body: Parameters<BookingsService['adminCreate']>[0]) {
    return this.bookings.adminCreate(body);
  }

  @Get(':id')
  @RequirePermission('Bookings', 'view')
  get(@Param('id') id: string) {
    return this.bookings.adminGet(decodeURIComponent(id));
  }

  @Post(':id/refund/approve')
  @RequirePermission('Refunds', 'approve')
  approveRefund(@Param('id') id: string) {
    return this.bookings.adminApproveRefund(decodeURIComponent(id));
  }

  @Post(':id/refund/decline')
  @RequirePermission('Refunds', 'approve')
  declineRefund(@Param('id') id: string) {
    return this.bookings.adminDeclineRefund(decodeURIComponent(id));
  }

  @Post(':id/refund/retry')
  @RequirePermission('Refunds', 'approve')
  retryRefund(@Param('id') id: string) {
    return this.bookings.retryRefund(decodeURIComponent(id));
  }

  @Post(':id/refund/external')
  @RequirePermission('Refunds', 'approve')
  recordExternalRefund(@Param('id') id: string, @Body() body: { refundId: string; amount?: number }) {
    return this.bookings.adminRecordExternalRefund(decodeURIComponent(id), body.refundId, body.amount);
  }

  @Post(':id/refund/check-status')
  @RequirePermission('Refunds', 'approve')
  checkRefundStatus(@Param('id') id: string) {
    return this.bookings.adminCheckRefundStatus(decodeURIComponent(id));
  }

  @Post(':id/resend-email')
  @RequirePermission('Bookings', 'edit')
  resendEmail(@Param('id') id: string) {
    return this.bookings.adminResendEmail(decodeURIComponent(id));
  }

  @Post(':id/note')
  @RequirePermission('Bookings', 'edit')
  setNote(@Param('id') id: string, @Body('note') note: string) {
    return this.bookings.adminSetNote(decodeURIComponent(id), note ?? '');
  }

  @Post(':id/guests')
  @RequirePermission('Bookings', 'edit')
  setGuests(@Param('id') id: string, @Body('guests') guests: { name: string; gender?: string; whatsapp?: string }[]) {
    return this.bookings.adminSetGuests(decodeURIComponent(id), guests ?? []);
  }

  @Post(':id/guest-email')
  @RequirePermission('Bookings', 'edit')
  setGuestEmail(@Param('id') id: string, @Body('email') email: string) {
    return this.bookings.adminSetGuestEmail(decodeURIComponent(id), email ?? '');
  }
}
