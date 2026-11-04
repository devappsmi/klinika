import { Module } from '@nestjs/common';
import { AppointmentsController, AppointmentsService } from './appointments.js';
import { SchedulesController, SchedulesService } from './schedules.js';

/**
 * Doctor schedules and appointments (BRD §4.3, UC-02): weekly / one-off sessions and leave →
 * slots → booking without double booking → confirm / reschedule / cancel / no-show →
 * check-in into the existing queue. Tables are tenant-isolated (migration 0008) and every
 * route is in the two-tenant harness.
 */
@Module({
  controllers: [SchedulesController, AppointmentsController],
  providers: [SchedulesService, AppointmentsService],
})
export class AppointmentsModule {}
