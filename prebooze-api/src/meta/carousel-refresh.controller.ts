import { Controller, Post, Logger } from '@nestjs/common';
import { CarouselRefreshService } from './carousel-refresh.service';

@Controller('meta/carousel')
export class CarouselRefreshController {
  private readonly log = new Logger('CarouselRefreshController');

  constructor(private carouselService: CarouselRefreshService) {}

  @Post('refresh')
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
