import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterAll, beforeAll, expect, it } from 'vitest';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const home = mkdtempSync(join(tmpdir(), 'kkh-'));
const env = { ...process.env, KKH_HOME: home } as Record<string, string>;
const run = (...args: string[]) =>
  execFileSync(process.execPath, [cli, ...args], { env, encoding: 'utf8' });

beforeAll(async () => {
  await import('../build.mjs' as string);
});
afterAll(() => rmSync(home, { recursive: true, force: true }));

it('prints one pairing key and keeps it unless a new one is asked for', () => {
  const key = /^[\w-]{32}$/m.exec(run('pair'))?.[0];
  expect(key).toBeTruthy();
  expect(run('pair')).toContain(key);
  expect(run('pair', '--new')).not.toContain(key);
});

it('serves tools over stdio and prints nothing else', async () => {
  const transport = new StdioClientTransport({ command: process.execPath, args: [cli], env });
  const client = new Client({ name: 'test', version: '1' });
  const errors: unknown[] = [];
  client.onerror = (e) => errors.push(e);
  await client.connect(transport);
  expect((await client.listTools()).tools).toHaveLength(22);
  await client.close();
  expect(errors).toEqual([]);
});
