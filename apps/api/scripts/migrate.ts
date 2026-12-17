/**
 * Minimal forward-only migration runner. Applies db/migrations/NNNN_*.sql in order, once each,
 * recording them in schema_migrations. Rollback files (*.down.sql) are applied manually in non-prod.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client } from 'pg';

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const dir = resolve(__dirname, '../../../db/migrations');
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Set((await client.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    const files = readdirSync(dir).filter((f) => /^\d{4}_.+(?<!\.down)\.sql$/.test(f)).sort();
    for (const f of files) {
      if (done.has(f)) continue;
      const sql = readFileSync(join(dir, f), 'utf8').replace(/^\uFEFF/, '');
      process.stdout.write(`Applying ${f}… `);
      await client.query(sql); // each file manages its own BEGIN/COMMIT
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [f]);
      console.log('done');
    }
    console.log('Migrations up to date.');
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
