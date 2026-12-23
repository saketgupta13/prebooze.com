import { Module } from '@nestjs/common';
import { BookingsController, AdminBookingsController } from './bookings.controller';
import { BookingsService } from './bookings.service';
import { HoldsService } from './holds.service';
import { RazorpayService } from '../payments/razorpay.service';
import { PhonePeService } from '../payments/phonepe.service';
import { WhatsappService } from '../notifications/whatsapp';
import { EmailService } from '../notifications/email';
import { redisProvider } from '../redis.provider';
import { JwtAuthGuard } from '../auth/jwt.guard';
import { StaffAuthGuard } from '../admin/staff-auth.guard';
import { PermissionGuard } from '../admin/permission.guard';
import { NotificationsService } from '../admin/notifications.service';
import { InvoicesService } from '../invoices/invoices.service';
import { StaffAlertsService } from '../notifications/staff-alerts';
import { WalletService } from '../wallet/wallet.service';
import { MetaConversionsService } from '../meta/meta-conversions.service';
import { LeadsService } from '../admin/leads.service';
import { OrgNotificationsService } from '../notifications/org-notifications';
import { PushService } from '../notifications/push';
import { OrgAccessService } from '../organizer/org-access.service';
import { GuestNotificationsService } from '../notifications/guest-notifications';
import { SalesCallingService } from '../admin/sales-calling.service';
import { SalesAssignmentService } from '../admin/sales-assignment.service';
import { SalesIncentiveService } from '../admin/sales-incentive.service';

// JwtModule is registered `global: true` in AuthModule, so JwtService is
// already available here without importing it again (see kyc.module.ts).
@Module({
  controllers: [BookingsController, AdminBookingsController],
  providers: [BookingsService, HoldsService, RazorpayService, PhonePeService, WhatsappService, EmailService, redisProvider, JwtAuthGuard, StaffAuthGuard, PermissionGuard, NotificationsService, InvoicesService, StaffAlertsService, WalletService, MetaConversionsService, LeadsService, OrgNotificationsService, PushService, OrgAccessService, GuestNotificationsService, SalesCallingService, SalesAssignmentService, SalesIncentiveService],
  // RazorpayWebhookController (SubscriptionsModule) calls
  // BookingsService.reconcilePayment for the payment.captured fallback.
  exports: [BookingsService],
})
export class BookingsModule {}
