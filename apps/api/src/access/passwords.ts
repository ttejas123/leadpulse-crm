import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
const DUMMY = `scrypt$16384$8$1$${Buffer.alloc(16).toString('base64')}$${Buffer.alloc(64).toString('base64')}`;

/** scrypt (N=16384, r=8, p=1), random 16-byte salt, self-describing format. */
export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt.toString('base64')}$${hash.toString('base64')}`;
}

/** Constant-time compare; does the same work for unknown users to avoid timing enumeration. */
export async function verifyPassword(pw: string, stored: string | null): Promise<boolean> {
  const [, N, r, p, saltB64, hashB64] = (stored ?? DUMMY).split('$');
  const expected = Buffer.from(hashB64, 'base64');
  const actual = await scrypt(pw, Buffer.from(saltB64, 'base64'), expected.length, { N: Number(N), r: Number(r), p: Number(p) });
  return !!stored && expected.length === actual.length && timingSafeEqual(expected, actual);
}
