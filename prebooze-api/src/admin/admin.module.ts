import { Module } from '@nestjs/common';
import { StaffAuthController } from './staff-auth.controller';
import { AdminStaffController, AdminRolesController } from './staff.controller';
import { AdminCustomersController } from './customers.controller';
import { AdminOrganizersController, AdminPromotersController, AdminLineupsController, AdminVenuesController } from './directory.controller';
import { AdminCmsController } from './cms.controller';
import { AdminLocationsController } from './locations.controller';
import { AdminCareersController } from './careers-admin.controller';
import { AdminReelsController } from './reels.controller';
import { AdminLedgerController } from './ledger.controller';
import { AdminReportsController, AdminSettingsController } from './reports.controller';
import { AdminGuestListController, AdminGuestListEntryController } from './guestlist.controller';
import { AdminLiveMonitorController, AdminLiveMonitorOverviewController } from './live-monitor.controller';
import { AdminNotificationsController } from './notifications.controller';
import { AdminDashboardController } from './dashboard.controller';
import { AdminPromosController } from './promos.controller';
import { AdminReviewsController } from './reviews.controller';
import { AdminReferralsController } from './referrals-admin.controller';
import { AdminCategoriesController } from './categories.controller';
import { AdminTrendingController } from './trending.controller';
import { AdminBroadcastController } from './broadcast.controller';
import { AdminVenueTypesController } from './venue-types.controller';
import { AdminAmenitiesController } from './amenities.controller';
import { AdminCartsController } from './carts.controller';
import { AdminPaymentsController } from './payments.controller';
import { AdminTransactionsController } from './transactions.controller';
import { TransactionsService } from './transactions.service';
import { MediaController } from './media.controller';
import { AdminSubTiersController } from './sub-tiers.controller';
import { AdminEmailTemplatesController } from './email-templates-admin.controller';
import { AdminInvoicesController } from '../invoices/invoices-admin.controller';
import { AdminSubscriptionsController } from './admin-subscriptions.controller';
import { AdminLeadsController, LeadDraftController } from './leads.controller';
import { SalesCallingController } from './sales-calling.controller';
import { SalesIncentiveController } from './sales-incentive.controller';
import { SalesIncentiveService } from './sales-incentive.service';
import { AdminSettlementsController } from './settlements.controller';
import { AdminSupportTicketsController } from './support-tickets.controller';
import { AppDownloadsController } from './app-downloads.controller';
import { AppDownloadsService } from './app-downloads.service';
import { JwtAuthGuard } from '../auth/jwt.guard';
import { StaffAuthService } from './staff-auth.service';
import { StaffService } from './staff.service';
import { CustomersService } from './customers.service';
import { DirectoryService } from './directory.service';
import { CmsService } from './cms.service';
import { LocationsService } from './locations.service';
import { CareersAdminService } from './careers-admin.service';
import { ReelsService } from './reels.service';
import { LedgerService } from './ledger.service';
import { ReportsService } from './reports.service';
import { GuestListService } from './guestlist.service';
import { LiveMonitorService } from './live-monitor.service';
import { NotificationsService } from './notifications.service';
import { DashboardService } from './dashboard.service';
import { PromosService } from './promos.service';
import { ReviewsService } from './reviews.service';
import { ReferralsAdminService } from './referrals-admin.service';
import { CategoriesService } from './categories.service';
import { TrendingService } from './trending.service';
import { BroadcastService } from './broadcast.service';
import { VenueTypesService } from './venue-types.service';
import { AmenitiesService } from './amenities.service';
import { CartsService } from './carts.service';
import { PaymentsService } from './payments.service';
import { CronService } from './cron.service';
import { SalesAssignmentService } from './sales-assignment.service';
import { SalesCallingService } from './sales-calling.service';
import { SubTiersService } from './sub-tiers.service';
import { EmailTemplatesAdminService } from './email-templates-admin.service';
import { InvoicesService } from '../invoices/invoices.service';
import { LeadsService } from './leads.service';
import { SettlementsService } from './settlements.service';
import { OrgNotificationsService } from '../notifications/org-notifications';
import { PushService } from '../notifications/push';
import { GuestNotificationsService } from '../notifications/guest-notifications';
import { AdminSupportTicketsService } from './support-tickets.service';
import { SocialService } from '../social/social.service';
import { StaffAuthGuard } from './staff-auth.guard';
import { OwnerOnlyGuard } from './owner-only.guard';
import { PermissionGuard } from './permission.guard';
import { StorageService } from '../kyc/storage.service';
import { WhatsappService } from '../notifications/whatsapp';
import { EmailService } from '../notifications/email';
import { StaffAlertsService } from '../notifications/staff-alerts';
import { RazorpayService } from '../payments/razorpay.service';
import { PhonePeService } from '../payments/phonepe.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { WalletService } from '../wallet/wallet.service';
import { FeaturedService } from '../featured/featured.service';
import { MarketingService } from '../marketing/marketing.service';
import { AnalyticsReportService } from '../analytics/analytics-report.service';
import { MetaInsightsService } from '../meta/meta-insights.service';
import { BookingsService } from '../bookings/bookings.service';
import { OrgAccessService } from '../organizer/org-access.service';
import { MetaConversionsService } from '../meta/meta-conversions.service';
import { HoldsService } from '../bookings/holds.service';
import { redisProvider } from '../redis.provider';

// JwtModule is registered `global: true` in AuthModule, so JwtService is
// already available here without importing it again (see kyc.module.ts).
@Module({
  controllers: [
    StaffAuthController,
    AdminStaffController,
    AdminRolesController,
    AdminCustomersController,
    AdminOrganizersController,
    AdminPromotersController,
    AdminLineupsController,
    AdminVenuesController,
    AdminCmsController,
    AdminLocationsController,
    AdminCareersController,
    AdminReelsController,
    AdminLedgerController,
    AdminReportsController,
    AdminSettingsController,
    AdminGuestListController,
    AdminGuestListEntryController,
    AdminLiveMonitorController,
    AdminLiveMonitorOverviewController,
    AdminNotificationsController,
    AdminDashboardController,
    AdminPromosController,
    AdminReviewsController,
    AdminReferralsController,
    AdminCategoriesController,
    AdminTrendingController,
    AdminBroadcastController,
    AdminVenueTypesController,
    AdminAmenitiesController,
    AdminCartsController,
    AdminPaymentsController,
    AdminTransactionsController,
    MediaController,
    AdminSubTiersController,
    AdminEmailTemplatesController,
    AdminInvoicesController,
    AdminSubscriptionsController,
    AdminLeadsController,
    SalesCallingController,
    SalesIncentiveController,
    LeadDraftController,
    AdminSettlementsController,
    AdminSupportTicketsController,
    AppDownloadsController,
  ],
  providers: [
    AppDownloadsService,
    JwtAuthGuard,
    StaffAuthService,
    StaffService,
    CustomersService,
    DirectoryService,
    CmsService,
    LocationsService,
    CareersAdminService,
    ReelsService,
    LedgerService,
    ReportsService,
    GuestListService,
    LiveMonitorService,
    NotificationsService,
    DashboardService,
    PromosService,
    ReviewsService,
    ReferralsAdminService,
    CategoriesService,
    TrendingService,
    BroadcastService,
    VenueTypesService,
    AmenitiesService,
    CartsService,
    OrgNotificationsService,
    GuestNotificationsService,
    PushService,
    PaymentsService,
    TransactionsService,
    SubTiersService,
    EmailTemplatesAdminService,
    InvoicesService,
    LeadsService,
    StorageService,
    WhatsappService,
    EmailService,
    StaffAlertsService,
    RazorpayService,
    PhonePeService,
    SubscriptionsService,
    FeaturedService,
    MarketingService,
    AnalyticsReportService,
    MetaInsightsService,
    BookingsService,
    OrgAccessService,
    MetaConversionsService,
    WalletService,
    HoldsService,
    CronService,
    SalesAssignmentService,
    SalesCallingService,
    SalesIncentiveService,
    SettlementsService,
    AdminSupportTicketsService,
    SocialService,
    StaffAuthGuard,
    OwnerOnlyGuard,
    PermissionGuard,
    redisProvider,
  ],
  exports: [StaffAuthGuard, PermissionGuard],
})
export class AdminModule {}
