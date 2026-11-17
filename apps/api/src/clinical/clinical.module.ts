import { Module } from '@nestjs/common';
import { CatalogsService } from './catalogs/catalogs.service.js';
import { CodeSystemsController, CodesController, MedicationsController } from './catalogs/catalogs.controller.js';
import { EncountersController } from './encounters/encounters.controller.js';
import { EncountersService } from './encounters/encounters.service.js';
import { ConsentsController, ConsentsService } from './patients/consents.js';
import { PatientsController } from './patients/patients.controller.js';
import { PatientsService } from './patients/patients.service.js';
import { PractitionersController, PractitionersService } from './practitioners/practitioners.js';
import { PrescriptionsController, PrescriptionsService } from './prescriptions/prescriptions.js';
import { QueueController, QueueService } from './queue/queue.js';
import { VisitsController, VisitsService } from './visits/visits.js';
import { DiagnosticCatalogController, DiagnosticCatalogService } from './orders/diagnostic-catalog.js';
import { LoincController, LoincService } from './orders/loinc.js';
import { OrdersController, OrdersService } from './orders/orders.js';

/**
 * Phase 2 MVP slice — the core clinical flow (BRD §4.1, §4.4): patient → queue →
 * encounter → prescription → sign-off. Every table it touches is tenant-isolated by RLS
 * (migration 0006) and every route is in the two-tenant harness.
 */
@Module({
  controllers: [PatientsController, ConsentsController, QueueController, EncountersController, PrescriptionsController, MedicationsController, CodeSystemsController, CodesController, PractitionersController, VisitsController, DiagnosticCatalogController, OrdersController, LoincController],
  providers: [PatientsService, ConsentsService, QueueService, EncountersService, PrescriptionsService, CatalogsService, PractitionersService, VisitsService, DiagnosticCatalogService, OrdersService, LoincService],
  exports: [PatientsService],
})
export class ClinicalModule {}
