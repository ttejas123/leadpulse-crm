import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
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
    ImportsController,
  ],
  providers: [
    DbService,
    SessionService,
    ImportProcessor,
    ReminderScheduler,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(CsrfMiddleware).exclude('health/(.*)').forRoutes('*');
  }
}
