import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
  PipeTransform,
  Injectable,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { zodFieldErrors, type ApiErrorBody, type z } from '@leadpulse/contracts';

type Code = ApiErrorBody['error']['code'];

export class AppError extends HttpException {
  constructor(status: number, public code: Code, message: string, public fields?: Record<string, string>) {
    super(message, status);
  }
}

export const Errors = {
  validation: (fields: Record<string, string>, msg = 'Check the highlighted fields.') => new AppError(422, 'VALIDATION_ERROR', msg, fields),
  unauthenticated: () => new AppError(401, 'UNAUTHENTICATED', 'Please sign in.'),
  forbidden: (msg = 'You do not have permission to do that.') => new AppError(403, 'FORBIDDEN', msg),
  /** Also used for resources that exist but are not disclosable to the caller. */
  notFound: (msg = 'Not found.') => new AppError(404, 'NOT_FOUND', msg),
  conflict: (msg: string) => new AppError(409, 'CONFLICT', msg),
  rateLimited: () => new AppError(429, 'RATE_LIMITED', 'Too many requests. Please wait and try again.'),
};

/** Validates request bodies/queries with the shared zod contracts. */
@Injectable()
export class ZodPipe<T extends z.ZodTypeAny> implements PipeTransform {
  constructor(private schema: T) {}
  transform(value: unknown): z.infer<T> {
    const r = this.schema.safeParse(value);
    if (!r.success) throw Errors.validation(zodFieldErrors(r.error));
    return r.data;
  }
}

/** Every error leaves the API in one structured, non-sensitive shape. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private log = new Logger('Errors');

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request & { requestId?: string }>();
    const requestId = req.requestId;

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let body: ApiErrorBody = { error: { code: 'INTERNAL', message: 'Something went wrong.', requestId } };

    if (exception instanceof AppError) {
      status = exception.getStatus();
      body = { error: { code: exception.code, message: exception.message, fields: exception.fields, requestId } };
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const code: Code = status === 404 ? 'NOT_FOUND' : status === 401 ? 'UNAUTHENTICATED' : status === 403 ? 'FORBIDDEN' : status === 413 || status === 400 ? 'VALIDATION_ERROR' : 'INTERNAL';
      body = { error: { code, message: status >= 500 ? 'Something went wrong.' : exception.message, requestId } };
    } else if (isPgError(exception) && exception.code === '23505') {
      status = 409;
      body = { error: { code: 'CONFLICT', message: 'That record already exists.', requestId } };
    } else if (isPgError(exception) && exception.code === '40001') {
      status = 409;
      body = { error: { code: 'CONFLICT', message: 'A concurrent change was detected. Please retry.', requestId } };
    }

    if (status >= 500) {
      // Log internals server-side only, with the request ID; never in the response.
      this.log.error({ requestId, path: req.path, err: exception instanceof Error ? exception.message : String(exception) });
    }
    res.status(status).json(body);
  }
}

function isPgError(e: unknown): e is { code: string } {
  return typeof e === 'object' && e !== null && 'code' in e && typeof (e as { code: unknown }).code === 'string';
}
