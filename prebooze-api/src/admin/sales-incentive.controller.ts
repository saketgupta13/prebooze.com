import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { SalesIncentiveService } from './sales-incentive.service';
import { StaffAuthGuard } from './staff-auth.guard';
import { PermissionGuard } from './permission.guard';
import { RequirePermission } from './permission.decorator';

const MODULE = 'Sales calling';

@Controller('admin/sales-incentive')
@UseGuards(StaffAuthGuard, PermissionGuard)
export class SalesIncentiveController {
  constructor(private incentive: SalesIncentiveService) {}

  @Get('month')
  @RequirePermission(MODULE, 'approve')
  computeAllForMonth(@Query('month') month?: string) {
    return this.incentive.computeAllForMonth(month ? new Date(month) : new Date());
  }

  @Get('register')
  @RequirePermission(MODULE, 'approve')
  payoutRegister() {
    return this.incentive.payoutRegister();
  }

  @Get(':staffId/bookings')
  @RequirePermission(MODULE, 'approve')
  bookingsForMonth(@Param('staffId') staffId: string, @Query('month') month?: string) {
    return this.incentive.bookingsForMonth(staffId, month ? new Date(month) : new Date());
  }

  @Post(':staffId/pay')
  @RequirePermission(MODULE, 'approve')
  markPaid(@Param('staffId') staffId: string, @Body() body: { month: string; utr: string }) {
    return this.incentive.markPaid(staffId, new Date(body.month), body.utr);
  }
}
