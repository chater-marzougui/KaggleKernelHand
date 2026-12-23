import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const folder = () => process.env.KKH_HOME ?? join(homedir(), '.kagglekernelhand');
const file = () => join(folder(), 'config.json');

export function loadSecret(): string | null {
  try {
    const { secret } = JSON.parse(readFileSync(file(), 'utf8'));
    return typeof secret === 'string' && secret.length >= 32 ? secret : null;
  } catch {
    return null;
  }
}

export function createSecret(): string {
  const secret = randomBytes(24).toString('base64url');
  mkdirSync(folder(), { recursive: true, mode: 0o700 });
  writeFileSync(file(), JSON.stringify({ secret }, null, 2) + '\n', { mode: 0o600 });
  return secret;
}
