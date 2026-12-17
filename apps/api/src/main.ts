import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { json } from 'express';
import { AppModule } from './app.module';
import { requestId } from './access/access';
import { config } from './config/config';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
    logger: config.isProd ? ['log', 'warn', 'error'] : ['log', 'warn', 'error', 'debug'],
  });
  app.set('trust proxy', 1);
  app.use(requestId);
  app.use(helmet());
  app.use(cookieParser());
  // Per-endpoint body limits: CSV preview may carry up to ~5 MB; everything else stays small.
  app.use('/api/v1/imports/preview', json({ limit: '6mb' }));
  app.use(json({ limit: '100kb' }));
  app.enableCors({ origin: config.corsOrigins, credentials: true });
  app.setGlobalPrefix('api/v1', { exclude: ['health/live', 'health/ready'] });
  app.enableShutdownHooks();
  await app.listen(config.port);
  new Logger('Bootstrap').log(`LeadPulse API listening on :${config.port} (${config.env})`);
}

bootstrap();
