import { MiddlewareConsumer, Module, NestModule, RequestMethod } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { DbService } from './common/db.service';
import { AllExceptionsFilter } from './common/errors';
import { AuthGuard, CsrfMiddleware } from './access/access';
import { AuthController } from './auth/auth.controller';
import { SessionService } from './auth/session.service';
import { WorkspacesController } from './workspaces/workspaces.controller';
import { LeadsController } from './modules/crm/leads.controller';
import { DealsController } from './modules/crm/deals.controller';
import { FollowUpsController } from './modules/crm/followups.controller';
import { ReportsController } from './modules/crm/reports.controller';
import { CompaniesController } from './modules/crm/companies.controller';
import { TargetsController } from './modules/crm/targets.controller';
import { AttachmentsController } from './modules/crm/attachments.controller';
import { SettingsController } from './modules/crm/settings.controller';
import { PublicFormsController } from './modules/crm/public-forms.controller';
import { WorkReportScheduler, WorkReportsController } from './modules/crm/work-reports.controller';
import { PaymentReminderScheduler, PaymentsController } from './modules/crm/payments.controller';
import { PortalController } from './modules/crm/portal.controller';
import { NotesController } from './modules/crm/notes.controller';
import { ImportProcessor, ImportsController, ReminderScheduler } from './modules/imports/imports.controller';
import { HealthController } from './health/health.controller';

/** Modular monolith: one deployable, feature-scoped controllers, shared auth/tenancy guard. */
@Module({
  controllers: [
    HealthController,
    AuthController,
    WorkspacesController,
    LeadsController,
    DealsController,
    FollowUpsController,
    ReportsController,
    CompaniesController,
    TargetsController,
    AttachmentsController,
    SettingsController,
    PublicFormsController,
    WorkReportsController,
    PaymentsController,
    PortalController,
    NotesController,
    ImportsController,
  ],
  providers: [
    DbService,
    SessionService,
    ImportProcessor,
    ReminderScheduler,
    WorkReportScheduler,
    PaymentReminderScheduler,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    // The website form may be embedded on another site (third-party iframe: no cookies), and it acts
    // without a session, so double-submit CSRF does not apply; it has its own abuse controls.
    consumer
      .apply(CsrfMiddleware)
      .exclude('health/(.*)', { path: 'public/forms/(.*)', method: RequestMethod.POST })
      .forRoutes('*');
  }
}
