import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { CarouselRefreshService } from './carousel-refresh.service';
import { CarouselRefreshController } from './carousel-refresh.controller';
import { MetaConversionsService } from './meta-conversions.service';

@Module({
  imports: [ScheduleModule.forRoot()],
  controllers: [CarouselRefreshController],
  providers: [CarouselRefreshService, MetaConversionsService],
  exports: [CarouselRefreshService, MetaConversionsService],
})
export class MetaModule {}
