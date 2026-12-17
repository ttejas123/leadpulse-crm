import { Body, Controller, Get, HttpCode, Logger, Req, ServiceUnavailableException } from '@nestjs/common';
import { Post } from '@nestjs/common';
import { contactRequestSchema, z } from '@leadpulse/contracts';
import { DbService } from '../common/db.service';
import { ZodPipe } from '../common/errors';
import { Public, rateLimit, type AuthedRequest } from '../access/access';

@Controller()
export class HealthController {
  private log = new Logger('Contact');
  constructor(private db: DbService) {}

  /** Liveness: process is up. Intentionally reveals nothing else. */
  @Public()
  @Get('health/live')
  live() {
    return { status: 'ok' };
  }

  /** Readiness: dependencies reachable. Restrict to the internal network at the load balancer. */
  @Public()
  @Get('health/ready')
  async ready() {
    try {
      await this.db.query('SELECT 1');
      return { status: 'ready' };
    } catch {
      throw new ServiceUnavailableException('not ready');
    }
  }

  /** Public contact form: validated, rate limited, never echoes input back. */
  @Public()
  @Post('public/contact')
  @HttpCode(202)
  contact(@Body(new ZodPipe(contactRequestSchema)) body: z.infer<typeof contactRequestSchema>, @Req() req: AuthedRequest) {
    rateLimit(`contact:${req.ip}`, 5, 3_600_000);
    // Hand off to the support inbox via the outbox/worker once a provider is approved.
    this.log.log({ requestId: req.requestId, topic: body.topic, length: body.message.length });
    return { ok: true };
  }
}
