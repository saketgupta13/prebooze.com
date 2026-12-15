import { Controller, Post, Logger, UseGuards } from '@nestjs/common';
import { CarouselRefreshService } from './carousel-refresh.service';
import { StaffAuthGuard } from '../admin/staff-auth.guard';
import { PermissionGuard } from '../admin/permission.guard';
import { RequirePermission } from '../admin/permission.decorator';

// This triggers real, live Meta ad writes (new ad creation + pausing the
// previous version) — was unguarded, so anyone who knew the URL could kick
// off a real ad-spend-affecting change with no staff auth at all.
@Controller('meta/carousel')
@UseGuards(StaffAuthGuard, PermissionGuard)
export class CarouselRefreshController {
  private readonly log = new Logger('CarouselRefreshController');

  constructor(private carouselService: CarouselRefreshService) {}

  @Post('refresh')
  @RequirePermission('Marketing campaigns', 'edit')
  async refreshCarousel() {
    try {
      this.log.log('Manual carousel refresh triggered');
      await this.carouselService.refreshCarouselAds();
      return { success: true, message: 'Carousel refresh completed' };
    } catch (error) {
      this.log.error(`Carousel refresh failed: ${(error as Error).message}`);
      return { success: false, error: (error as Error).message };
    }
  }
}
