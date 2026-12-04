import { Controller, Get, UseGuards } from '@nestjs/common';
import { AppDownloadsService } from './app-downloads.service';
import { StaffAuthGuard } from './staff-auth.guard';
import { PermissionGuard } from './permission.guard';
import { RequirePermission } from './permission.decorator';

/** Real Play Store + App Store download numbers — gated on the existing
 * 'Analytics' module rather than a new PERM_MODULES entry, same access
 * as the rest of admin analytics. */
@Controller('admin/app-downloads')
@UseGuards(StaffAuthGuard, PermissionGuard)
export class AppDownloadsController {
  constructor(private appDownloads: AppDownloadsService) {}

  @Get()
  @RequirePermission('Analytics', 'view')
  get() {
    return this.appDownloads.overview();
  }

  @Get('cities')
  @RequirePermission('Analytics', 'view')
  cities() {
    return this.appDownloads.citiesBreakdown();
  }
}
