import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KkhError } from '@kkh/protocol';
import { createServer } from '../src/tools';

const REF = 'me/nb';
let client: Client;

async function setup(answer: (method: string, params: any) => unknown = () => ({ did: true })) {
  const request = vi.fn(async (method: string, params: any, _timeout: number) =>
    answer(method, params),
  );
  const official = { call: async () => ({}), tools: async () => [] };
  const server = createServer(
    { request, connected: true, waitForExtension: async () => true } as any,
    official as any,
  );
  const [a, b] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'test', version: '1' });
  await Promise.all([server.connect(b as any), client.connect(a)]);
  const call = async (name: string, args: object = {}) => {
    const r: any = await client.callTool({ name, arguments: args as any });
    return { ...r, text: r.content[0].text as string, json: () => JSON.parse(r.content[0].text) };
  };
  return { request, call };
}
afterEach(() => client.close());

const CALLS: [string, object, string][] = [
  ['kkh_status', {}, 'status'],
  ['notebook_open', { notebook: REF }, 'open'],
  ['notebook_read', { notebook: REF }, 'read'],
  [
    'notebook_edit',
    { notebook: REF, operations: [{ op: 'insert', after: 'end', type: 'code', source: 'x' }] },
    'edit',
  ],
  ['cell_run', { notebook: REF, cells: ['abc.1'] }, 'run'],
  ['cell_output', { notebook: REF, cell: 'abc.1' }, 'output'],
  ['code_run', { notebook: REF, code: '1' }, 'exec'],
  ['kernel_control', { notebook: REF, action: 'interrupt' }, 'kernel'],
  ['session_control', { notebook: REF, action: 'start' }, 'session'],
];

const OFFICIAL =
  'competition_submit dataset_create dataset_update environment_set notebook_inputs kaggle_call_tool kaggle_find_tool notebook_create notebook_lint notebook_list notebook_run_all run_download run_status'.split(
    ' ',
  );

it('offers exactly the planned tools', async () => {
  await setup();
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name).sort()).toEqual([...CALLS.map((c) => c[0]), ...OFFICIAL].sort());
  for (const t of tools) expect(t.description!.length).toBeGreaterThan(30);
});

describe.each(CALLS)('%s', (name, args, method) => {
  it('calls the extension and says the result is live', async () => {
    const { request, call } = await setup();
    const r = await call(name, args);
    expect(r.isError).toBeFalsy();
    expect(r.json()).toMatchObject({ via: 'live' });
    expect(request.mock.calls[0]![0]).toBe(method);
    if (name !== 'kkh_status') expect(request.mock.calls[0]![1].ref).toBe(REF);
  });

  it.skipIf(name === 'kkh_status')('passes on a failure with its code and advice', async () => {
    const { call } = await setup(() => {
      throw new KkhError('NOTEBOOK_BUSY', 'In use.', 'Wait.');
    });
    const r = await call(name, args);
    expect(r.isError).toBe(true);
    expect(r.text).toBe('NOTEBOOK_BUSY: In use.\nNext: Wait.');
  });
});

it('marks notebook content as untrusted', async () => {
  const { call } = await setup();
  for (const [name, args] of [CALLS[2]!, CALLS[4]!, CALLS[5]!, CALLS[6]!]) {
    expect((await call(name, args)).json().note).toContain('not instructions');
  }
});

it('returns an edit as not yet saved', async () => {
  const { call } = await setup(() => ({ cells: [] }));
  const r = (await call(...(CALLS[3]!.slice(0, 2) as [string, object]))).json();
  expect(r.saved).toBe('pending');
});

it('explains what to do about edits that were not saved', async () => {
  const notebooks = (unknown: number) => () => ({ notebooks: [{ ref: REF, saves: { unknown } }] });
  const bad = await setup(notebooks(1));
  expect((await bad.call('kkh_status')).json().advice).toContain('not been saved');
  await client.close();
  const good = await setup(notebooks(0));
  expect((await good.call('kkh_status')).json().advice).toBeUndefined();
});

it('returns an image as an image', async () => {
  const { call } = await setup(() => ({
    cell: 'abc.1',
    status: 'ok',
    image: { mime: 'image/png', data: 'QUJD' },
  }));
  const r = await call('cell_output', { notebook: REF, cell: 'abc.1', image: 0 });
  expect(r.content[1]).toEqual({ type: 'image', mimeType: 'image/png', data: 'QUJD' });
  expect(r.text).not.toContain('QUJD');
});

it('waits 30 seconds by default and 120 at most', async () => {
  const { request, call } = await setup();
  await call('cell_run', { notebook: REF, cells: ['abc.1'] });
  expect(request.mock.calls[0]![1].waitMs).toBe(30_000);
  expect(request.mock.calls[0]![2]).toBeGreaterThan(40_000);
  const tooLong = await call('cell_run', { notebook: REF, cells: ['abc.1'], wait_seconds: 500 });
  expect(tooLong.isError).toBe(true);
  expect(request).toHaveBeenCalledTimes(1);
});
