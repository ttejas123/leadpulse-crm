/** Loads synthetic demo data (db/seeds). Refuses to run against production. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { hashPassword } from '../src/access/passwords';

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed a production database.');
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const hash = await hashPassword('LeadPulse-demo-2026');
  // The seed uses psql-style :'password_hash'; substitute it as a properly quoted literal.
  const sql = readFileSync(resolve(__dirname, '../../../db/seeds/0001_demo.sql'), 'utf8')
    .replace(/^\uFEFF/, '')
    .replaceAll(":'password_hash'", `'${hash.replace(/'/g, "''")}'`);
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(sql);
    console.log('Seeded synthetic demo data. Sign in as owner@example.com / LeadPulse-demo-2026');
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
