import bcrypt from 'bcryptjs';
import { getAuthConfig } from './auth.config.ts';

// bcrypt (the pure-JS bcryptjs: same algorithm and hash format as the native module, no build step
// in the Docker image). bcrypt reads at most 72 bytes; the register schema rejects longer passwords
// instead of silently ignoring the rest.

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, getAuthConfig().bcryptCost);
}

export function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

// Login compares against this when the email is unknown, so both failures take the same time and
// the response time does not reveal which emails are registered.
let dummyHash: Promise<string> | undefined;
export async function burnPasswordCheck(password: string): Promise<void> {
  dummyHash ??= bcrypt.hash('not-a-real-password', getAuthConfig().bcryptCost);
  await bcrypt.compare(password, await dummyHash);
}
