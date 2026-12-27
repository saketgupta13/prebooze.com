import { Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { SalesCallingService } from './sales-calling.service';
import { StaffAuthGuard } from './staff-auth.guard';
import { PermissionGuard } from './permission.guard';
import { RequirePermission } from './permission.decorator';
import type { StaffTokenPayload } from './staff-auth.guard';

const MODULE = 'Sales calling';
type StaffReq = { staff: StaffTokenPayload };

/** 'Sales Person' is the only role actually scoped down to its own queue —
 * everyone else with this module's view permission (Sales Manager, Owner,
 * Manager) sees the whole program, same "undefined scope = unrestricted"
 * convention LeadsService.scopeFor already uses. roleName comes straight
 * off the staff JWT, no extra DB round-trip needed to know it. */
function scopeOf(req: StaffReq): string | undefined {
  return req.staff.roleName === 'Sales Person' ? req.staff.staffId : undefined;
}

@Controller('admin/sales-calling')
@UseGuards(StaffAuthGuard, PermissionGuard)
export class SalesCallingController {
  constructor(private sales: SalesCallingService) {}

  @Get('carts')
  @RequirePermission(MODULE, 'view')
  listCarts(@Req() req: StaffReq) {
    return this.sales.listCarts(scopeOf(req));
  }

  @Get('booking/:id')
  @RequirePermission(MODULE, 'view')
  bookingDetail(@Param('id') id: string, @Req() req: StaffReq) {
    return this.sales.bookingDetailForNotification(decodeURIComponent(id), scopeOf(req));
  }

  /** Self-service version of the Manager-only staff/:id/redistribute
   * below — a Sales Person can offload their OWN open backlog to the rest
   * of the team if they're overloaded, but (unlike the Manager route)
   * can't touch anyone else's queue: always acts on the caller's own
   * staffId, 'edit' permission only, never takes an :id param (Saket's
   * ask, 2026-12-27 — explicitly scoped narrower than full Manager
   * access). */
  @Post('me/redistribute')
  @RequirePermission(MODULE, 'edit')
  redistributeMyBacklog(@Req() req: StaffReq) {
    return this.sales.redistributeStaffBacklog(req.staff.staffId);
  }

  @Post('carts/:id/call')
  @RequirePermission(MODULE, 'edit')
  logCartCall(
    @Param('id') id: string,
    @Body() body: { outcome: string; note?: string; nextFollowUpAt?: string; force?: boolean },
    @Req() req: StaffReq,
  ) {
    return this.sales.logCartCall(id, req.staff.staffId, body.outcome, body.note, body.nextFollowUpAt, scopeOf(req), body.force);
  }

  @Post('carts/:id/reassign')
  @RequirePermission(MODULE, 'approve')
  reassignCart(@Param('id') id: string, @Body('staffId') staffId: string, @Req() req: StaffReq) {
    return this.sales.reassignCart(id, staffId, req.staff.staffId);
  }

  @Get('customers')
  @RequirePermission(MODULE, 'view')
  listCustomers(@Req() req: StaffReq) {
    return this.sales.listCustomers(scopeOf(req));
  }

  @Post('customers/:id/call')
  @RequirePermission(MODULE, 'edit')
  logCustomerCall(
    @Param('id') id: string,
    @Body() body: { outcome: string; note?: string; nextFollowUpAt?: string; force?: boolean },
    @Req() req: StaffReq,
  ) {
    return this.sales.logCustomerCall(id, req.staff.staffId, body.outcome, body.note, body.nextFollowUpAt, scopeOf(req), body.force);
  }

  @Patch('customers/:id/profile')
  @RequirePermission(MODULE, 'edit')
  updateCustomerProfile(@Param('id') id: string, @Body() body: { city?: string; gender?: string; lastLoginPlatform?: 'app' | 'web' }, @Req() req: StaffReq) {
    return this.sales.updateCustomerProfile(id, body, scopeOf(req));
  }

  @Post('customers/:id/reassign')
  @RequirePermission(MODULE, 'approve')
  reassignCustomer(@Param('id') id: string, @Body('staffId') staffId: string, @Req() req: StaffReq) {
    return this.sales.reassignCustomer(id, staffId, req.staff.staffId);
  }

  @Get('reassignment-log')
  @RequirePermission(MODULE, 'approve')
  reassignmentLog() {
    return this.sales.reassignmentLog();
  }

  @Get('staff')
  @RequirePermission(MODULE, 'approve')
  listSalesStaff() {
    return this.sales.listSalesStaff();
  }

  @Patch('staff/:id')
  @RequirePermission(MODULE, 'approve')
  updateSalesStaff(
    @Param('id') id: string,
    @Body() body: { salesCities?: string[]; salesQueues?: string[]; salesActive?: boolean; callTarget?: number | null; conversionTarget?: number | null; incentiveMonthlyTarget?: number; phone?: string },
  ) {
    return this.sales.updateSalesStaff(id, body);
  }

  @Post('staff/:id/redistribute')
  @RequirePermission(MODULE, 'approve')
  redistributeStaffBacklog(@Param('id') id: string) {
    return this.sales.redistributeStaffBacklog(id);
  }

  /** "Share old data too, evenly" — Manager-only, pools and re-deals
   * every open item across everyone currently eligible for that city's
   * queue, not just moving one person's share away. */
  @Post('rebalance')
  @RequirePermission(MODULE, 'approve')
  rebalanceCityQueue(@Body() body: { city: string; queueType: 'cart' | 'customer' }) {
    return this.sales.rebalanceCityQueue(body.city, body.queueType);
  }

  @Get('settings')
  @RequirePermission(MODULE, 'approve')
  getSettings() {
    return this.sales.getSettings();
  }

  @Patch('settings')
  @RequirePermission(MODULE, 'approve')
  updateSettings(@Body() body: { salesNoCityFallbackCity?: string; salesIncentiveLowRate?: number; salesIncentiveHighRate?: number; salesIncentiveBracketLow?: number; salesIncentiveBracketHigh?: number }) {
    return this.sales.updateSettings(body);
  }

  @Get('dashboard')
  @RequirePermission(MODULE, 'approve')
  managerDashboard(@Query('month') month?: string) {
    return this.sales.managerDashboard(month ? new Date(month) : undefined);
  }
}
