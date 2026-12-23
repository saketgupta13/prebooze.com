import { Module } from '@nestjs/common';
import { CarouselRefreshService } from './carousel-refresh.service';
import { CarouselRefreshController } from './carousel-refresh.controller';
import { MetaConversionsService } from './meta-conversions.service';

// ScheduleModule.forRoot() is already called once in AppModule — every
// @Cron handler in the whole app (not just this module's own) was firing
// TWICE on every tick because this module called .forRoot() again,
// registering a second CronJob for every decorated method app-wide. Real
// bug caught 2026-12-23 via doubled sales-calling notifications, but it
// was duplicating every single cron job in the app, not just those.
@Module({
  controllers: [CarouselRefreshController],
  providers: [CarouselRefreshService, MetaConversionsService],
  exports: [CarouselRefreshService, MetaConversionsService],
})
export class MetaModule {}
