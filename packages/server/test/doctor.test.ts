import { expect, it } from 'vitest';
import { diagnose } from '../src/doctor';

const good = {
  nodeVersion: '22.1.0',
  paired: true,
  quota: async () => ({ gpu_quota: {} }),
  cliVersion: async () => 'Kaggle CLI 2.2.6',
  chrome: async () => true,
};
const failed = async (o: object) => (await diagnose({ ...good, ...o })).filter((r) => !r.ok);

it('passes a complete setup', async () => {
  expect(await failed({})).toEqual([]);
});

it.each([
  ['an old Node', { nodeVersion: '20.9.0' }, 'nodejs.org'],
  ['no pairing key', { paired: false }, 'kagglekernelhand pair'],
  [
    'a bad token',
    {
      quota: async () => {
        throw new Error('Kaggle did not accept the API token.');
      },
    },
    'kaggle.com/settings/api',
  ],
  ['no CLI', { cliVersion: async () => null }, 'pip install kaggle'],
  ['no extension', { chrome: async () => false }, 'extension'],
])('says how to fix %s', async (_name, change, advice) => {
  const problems = await failed(change);
  expect(problems).toHaveLength(1);
  expect(problems[0]!.fix).toContain(advice);
});
