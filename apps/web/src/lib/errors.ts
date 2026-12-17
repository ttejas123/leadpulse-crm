import type { ApiErrorBody } from '@leadpulse/contracts';

export type ApiErrorCode = ApiErrorBody['error']['code'];

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: ApiErrorCode,
    message: string,
    public fields?: Record<string, string>,
    public requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  get isConflict() {
    return this.status === 409;
  }
}

export const forbidden = (msg = 'You do not have permission to do that.') => new ApiError(403, 'FORBIDDEN', msg);
export const notFound = (msg = 'Not found.') => new ApiError(404, 'NOT_FOUND', msg);
export const conflict = (msg: string) => new ApiError(409, 'CONFLICT', msg);
export const invalid = (fields: Record<string, string>, msg = 'Check the highlighted fields.') =>
  new ApiError(422, 'VALIDATION_ERROR', msg, fields);

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return 'Something went wrong.';
}
