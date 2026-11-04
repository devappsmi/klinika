import { Module } from '@nestjs/common';
import { BreakGlassController, NotificationsController } from './breakglass.controller.js';
import { BreakGlassService } from './breakglass.service.js';

@Module({
  controllers: [BreakGlassController, NotificationsController],
  providers: [BreakGlassService],
})
export class BreakGlassModule {}
