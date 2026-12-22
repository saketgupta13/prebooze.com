import { Controller, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import { NotificationsService } from './notifications.service';
import { StaffAuthGuard } from './staff-auth.guard';
import type { StaffTokenPayload } from './staff-auth.guard';

type StaffReq = { staff: StaffTokenPayload };

/** No PermissionGuard/module gate — a shared feed any authenticated staff
 * member can see, matching the mock (NotificationsPanel isn't role-filtered
 * at all) — EXCEPT a Sales Person, who gets their own personal feed
 * instead (see NotificationsService.list's role branch). */
@Controller('admin/notifications')
@UseGuards(StaffAuthGuard)
export class AdminNotificationsController {
  constructor(private notifications: NotificationsService) {}

  @Get()
  list(@Req() req: StaffReq) {
    return this.notifications.list(req.staff.staffId, req.staff.roleName);
  }

  @Post(':id/read')
  markRead(@Param('id') id: string) {
    return this.notifications.markRead(id);
  }

  @Post('mark-all-read')
  markAllRead() {
    return this.notifications.markAllRead();
  }
}
