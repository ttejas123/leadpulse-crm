/** Typed, validated environment configuration. Fails fast at boot on missing values. */
function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required environment variable ${name}`);
  return v;
}

export const config = {
  env: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT ?? 3000),
  logLevel: process.env.LOG_LEVEL ?? 'info',
  appBaseUrl: process.env.APP_BASE_URL ?? 'http://localhost:5173',
  corsOrigins: (process.env.CORS_ALLOWED_ORIGINS ?? 'http://localhost:5173').split(',').map((s) => s.trim()),
  databaseUrl: required('DATABASE_URL'),
  sessionSecret: required('SESSION_SECRET'),
  sessionTtlMinutes: Number(process.env.SESSION_TTL_MINUTES ?? 15),
  refreshTtlDays: Number(process.env.REFRESH_TTL_DAYS ?? 14),
  importMaxBytes: Number(process.env.IMPORT_MAX_BYTES ?? 5 * 1024 * 1024),
  get isProd() {
    return this.env === 'production';
  },
};

if (config.isProd && config.sessionSecret.length < 32) {
  throw new Error('SESSION_SECRET must be at least 32 characters in production');
}
