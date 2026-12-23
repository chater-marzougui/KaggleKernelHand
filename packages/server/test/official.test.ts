import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KkhError } from '@kkh/protocol';
import { Official } from '../src/official';
import { lintCells } from '../src/lint';
import { createServer } from '../src/tools';

const TOKEN = 'KGAT_secret0123456789';
const JWT = 'eyJhbGciOiJkaXIi.eyJzdWIiOiIxIn0.c2lnbmF0dXJl';
const REF = 'me/nb';

const draft = (over: object = {}, kaggle: object = {}) => ({
  metadata: {
    ref: REF,
    title: 'nb',
    language: 'python',
    kernel_type: 'notebook',
    is_private: true,
    enable_gpu: false,
    enable_tpu: false,
    enable_internet: true,
    machine_shape: 'None',
    dataset_data_sources: ['uciml/iris'],
    competition_data_sources: ['titanic'],
    category_ids: ['tag'],
    ...over,
  },
  blob: {
    source: JSON.stringify({
      metadata: { kaggle: { dataSources: [{}, {}], ...kaggle } },
      nbformat: 4,
      cells: [
        { cell_type: 'markdown', source: ['# T\n', 'x'] },
        { cell_type: 'code', source: 'print(undefined_name)' },
      ],
    }),
  },
});

/** Plays Kaggle's official MCP server. */
function fakeKaggle(answers: Record<string, (request: any) => unknown> = {}) {
  const calls: { name: string; request: any }[] = [];
  const fetcher = vi.fn(async (url: any, init: any = {}) => {
    if (!String(url).startsWith('https://www.kaggle.com/mcp')) return new Response('file content');
    if (init.headers.Authorization !== `Bearer ${TOKEN}`) return new Response('', { status: 401 });
    const { method, params } = JSON.parse(init.body);
    let result: unknown;
    if (method === 'tools/list') {
      const inputSchema = {
        type: 'object',
        properties: {
          request: {
            type: 'object',
            properties: {
              slug: { type: 'string' },
              hasSlug: { type: 'boolean' },
              slugNullable: { type: ['string', 'null'] },
              tagsSetter: { type: 'array' },
            },
          },
        },
      };
      result = {
        tools: ['get_model', 'create_model', 'authorize', 'get_brand_new_thing'].map((name) => ({
          name,
          description: `${name} description`,
          inputSchema,
        })),
      };
    } else {
      const { name, arguments: args } = params;
      calls.push({ name, request: args.request });
      try {
        const value = answers[name]?.(args.request) ?? {};
        result = { content: [{ type: 'text', text: JSON.stringify(value) }] };
      } catch (e: any) {
        result = { isError: true, content: [{ type: 'text', text: e.message }] };
      }
    }
    return new Response(
      `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result })}\n\n`,
    );
  });
  return { calls, official: new Official({ fetch: fetcher as any, token: () => TOKEN }), fetcher };
}

let client: Client;
interface Options {
  answers?: Record<string, (request: any) => unknown>;
  live?: (method: string, params: any) => unknown;
  elicit?: 'accept' | 'decline';
}
async function setup({ answers, live, elicit }: Options = {}) {
  const kaggle = fakeKaggle({ get_notebook_info: () => draft(), ...answers });
  const request = vi.fn(async (method: string, params: any) => {
    if (live) return live(method, params);
    throw new KkhError('EXTENSION_NOT_CONNECTED', 'No Chrome.', 'Open it.');
  });
  const link = { request, connected: Boolean(live), waitForExtension: async () => Boolean(live) };
  const server = createServer(link as any, kaggle.official);
  const [a, b] = InMemoryTransport.createLinkedPair();
  client = new Client(
    { name: 'test', version: '1' },
    elicit ? { capabilities: { elicitation: { form: {} } } } : {},
  );
  if (elicit) {
    client.setRequestHandler('elicitation/create', async () =>
      elicit === 'accept'
        ? { action: 'accept', content: { approve: true } }
        : { action: 'decline' },
    );
  }
  await Promise.all([server.connect(b as any), client.connect(a)]);
  const call = async (name: string, args: object = {}) => {
    const r: any = await client.callTool({ name, arguments: args as any });
    return { ...r, text: r.content[0].text as string, json: () => JSON.parse(r.content[0].text) };
  };
  return { ...kaggle, call, request };
}
afterEach(() => client?.close());

describe('the official client', () => {
  it('explains a missing or refused token without showing it', async () => {
    const none = new Official({ fetch: vi.fn() as any, token: () => null });
    await expect(none.call('x')).rejects.toMatchObject({ code: 'KAGGLE_AUTH' });
    const bad = new Official({
      fetch: (async () => new Response('', { status: 401 })) as any,
      token: () => 'KGAT_bad',
    });
    await expect(bad.call('x')).rejects.toMatchObject({ code: 'KAGGLE_AUTH' });
    await expect(bad.call('x')).rejects.not.toThrow('KGAT_bad');
  });

  it("explains Kaggle's answer for something that does not exist", async () => {
    const { official } = fakeKaggle({
      get_notebook_info: () => {
        throw new Error("Permission 'kernels.get' was denied");
      },
    });
    await expect(official.call('get_notebook_info')).rejects.toThrow('does not exist, or');
  });

  it('reports a network failure', async () => {
    const off = new Official({
      fetch: (async () => {
        throw new TypeError('fetch failed');
      }) as any,
      token: () => TOKEN,
    });
    await expect(off.call('x')).rejects.toMatchObject({ code: 'KAGGLE_ERROR' });
  });
});

describe('creating a notebook', () => {
  it('is private, not run, and can never add to an existing notebook', async () => {
    const { call, calls } = await setup({
      answers: {
        save_notebook: () => ({ ref: '/code/me/my-new-one', url: 'u', version_number: 1 }),
      },
    });
    const r = await call('notebook_create', {
      title: 'My new one',
      cells: [{ type: 'code', source: 'x = 1' }],
      datasets: ['uciml/iris'],
    });
    expect(r.json()).toMatchObject({ via: 'official', notebook: 'me/my-new-one' });
    const { request } = calls[0]!;
    expect(request).toMatchObject({
      newTitle: 'My new one',
      isPrivate: true,
      enableInternet: false,
      kernelExecutionType: 'QuickSave',
      datasetDataSources: ['uciml/iris'],
    });
    expect(request).not.toHaveProperty('slug');
    expect(request).not.toHaveProperty('id');
    expect(JSON.parse(request.text).metadata.kaggle.accelerator).toBe('none');
    expect(JSON.parse(request.text).cells[0]).toMatchObject({ cell_type: 'code', source: 'x = 1' });
  });
});

it('asks before creating a notebook with internet access', async () => {
  const args = { title: 'Online one', cells: [{ type: 'code', source: '1' }], internet: true };
  const no = await setup({ elicit: 'decline' });
  expect((await no.call('notebook_create', args)).text).toMatch(/^APPROVAL_DENIED/);
  expect(no.calls).toEqual([]);
  const many = Array.from({ length: 21 }, (_, i) => `me/d${i}`);
  // More than the question can show in full.
  expect((await no.call('notebook_create', { ...args, datasets: many })).isError).toBe(true);
  expect(no.calls).toEqual([]);
  await client.close();
  const yes = await setup({ elicit: 'accept' });
  await yes.call('notebook_create', args);
  expect(yes.calls[0]!.request.enableInternet).toBe(true);
});

describe('running a whole notebook', () => {
  const answers = { save_notebook: () => ({ ref: '/code/me/nb', version_number: 4 }) };

  it('sends every current setting back, because Kaggle drops what is left out', async () => {
    const { call, calls } = await setup({ answers, elicit: 'accept' });
    const r = await call('notebook_run_all', { notebook: REF });
    expect(r.json()).toMatchObject({ version: 4 });
    expect(r.json().lint[0]).toMatchObject({ cell: 2, code: 'F821' });
    const { request } = calls.find((c) => c.name === 'save_notebook')!;
    expect(request).toMatchObject({
      slug: REF,
      isPrivate: true,
      enableInternet: true,
      enableGpu: false,
      enableTpu: false,
      datasetDataSources: ['uciml/iris'],
      competitionDataSources: ['titanic'],
      kernelDataSources: [],
      modelDataSources: [],
      categoryIds: ['tag'],
      kernelExecutionType: 'SaveAndRunAll',
      text: draft().blob.source,
    });
  });

  it('keeps a public notebook public and a private one private', async () => {
    const { call, calls } = await setup({
      elicit: 'accept',
      answers: { ...answers, get_notebook_info: () => draft({ is_private: false }) },
    });
    await call('notebook_run_all', { notebook: REF });
    expect(calls.find((c) => c.name === 'save_notebook')!.request.isPrivate).toBe(false);
  });

  it('refuses when privacy or attached data cannot be read', async () => {
    for (const info of [
      draft({ is_private: undefined }),
      draft({}, { dataSources: [{}, {}, {}] }),
    ]) {
      const { call, calls } = await setup({
        answers: { ...answers, get_notebook_info: () => info },
      });
      expect((await call('notebook_run_all', { notebook: REF })).text).toMatch(/^KAGGLE_ERROR/);
      expect(calls.some((c) => c.name === 'save_notebook')).toBe(false);
      await client.close();
    }
  });

  it.each([
    [{ pending: 1, unknown: 0 }, true],
    [{ pending: 0, unknown: 1 }, true],
    [{ pending: 0, unknown: 0 }, false],
  ])('with live saves %j refuses: %s', async (saves, refuses) => {
    const { call, calls } = await setup({
      answers,
      live: () => ({ notebooks: [{ ref: REF, allowed: true, saves }] }),
    });
    const r = await call('notebook_run_all', { notebook: REF });
    expect(r.text.startsWith('SAVE_PENDING')).toBe(refuses);
    expect(calls.some((c) => c.name === 'save_notebook')).toBe(!refuses);
  });

  it.each([
    ['a GPU asked for', { accelerator: 'gpu_t4x2' }, {}],
    ['a GPU already set', {}, { enable_gpu: true, machine_shape: 'NvidiaTeslaT4' }],
  ])('asks before %s', async (_name, args, meta) => {
    const options = { answers: { ...answers, get_notebook_info: () => draft(meta) } };
    const run = async (o: Options) => {
      const { call, calls } = await setup({ ...options, ...o });
      const r = await call('notebook_run_all', { notebook: REF, ...args });
      await client.close();
      return { text: r.text, request: calls.find((c) => c.name === 'save_notebook')?.request };
    };
    expect((await run({})).text).toMatch(/^APPROVAL_UNAVAILABLE/);
    expect((await run({ elicit: 'decline' })).text).toMatch(/^APPROVAL_DENIED/);
    expect((await run({ elicit: 'decline' })).request).toBeUndefined();
    expect((await run({ elicit: 'accept' })).request).toMatchObject({
      enableGpu: true,
      machineShape: 'NvidiaTeslaT4',
    });
  });

  it('asks before running a notebook the user has not allowed, once', async () => {
    const none = await setup({ answers });
    const refused = await none.call('notebook_run_all', { notebook: REF });
    expect(refused.text).toMatch(/^APPROVAL_UNAVAILABLE/);
    expect(none.calls.some((c) => c.name === 'save_notebook')).toBe(false);
    await client.close();

    let asked = 0;
    const { call } = await setup({
      answers,
      live: (method) => {
        if (method !== 'approve') return { notebooks: [] };
        asked++;
        return { approved: true };
      },
    });
    await call('notebook_run_all', { notebook: REF });
    await call('notebook_run_all', { notebook: REF });
    expect(asked).toBe(1);
  });

  it('runs a notebook it created itself without asking', async () => {
    const { call, calls } = await setup({ answers });
    await call('notebook_create', { title: 'My own', cells: [{ type: 'code', source: '1' }] });
    await call('notebook_run_all', { notebook: REF });
    expect(calls.filter((c) => c.name === 'save_notebook')).toHaveLength(2);
  });

  it('asks in Chrome when the extension is connected', async () => {
    const asked: any[] = [];
    const { call } = await setup({
      answers,
      elicit: 'accept',
      live: (method, params) => {
        if (method !== 'approve') return { notebooks: [] };
        asked.push(params);
        return { approved: false };
      },
    });
    const r = await call('notebook_run_all', { notebook: REF, accelerator: 'gpu_t4x2' });
    expect(r.text).toMatch(/^APPROVAL_DENIED/);
    expect(asked).toHaveLength(1);
  });
});

describe('results of a run', () => {
  const log = JSON.stringify([
    { stream_name: 'stderr', data: '0.00s - Debugger warning: frozen modules\n' },
    { stream_name: 'stdout', data: 'hello\n' },
    { stream_name: 'stderr', data: '\u001b[31mZeroDivisionError\u001b[0m\n' },
  ]);
  const url = `https://www.kaggleusercontent.com/kf/1/${JWT}/out.txt`;
  const answers = {
    get_notebook_session_status: () => ({ status: 'ERROR', failure_message: 'failed' }),
    list_notebook_session_output: () => ({
      log,
      files: [
        { file_name: 'out.txt', url },
        { file_name: '../../evil.txt', url },
      ],
    }),
  };

  it('gives state, a readable log and file names, but no signed addresses', async () => {
    const { call } = await setup({ answers });
    const r = await call('run_status', { notebook: REF });
    expect(r.json()).toMatchObject({
      state: 'error',
      problem: 'failed',
      files: ['out.txt', '../../evil.txt'],
    });
    expect(r.json().log).toBe('hello\nZeroDivisionError\n');
    expect(r.text).not.toContain('eyJ');
  });

  it('tells a queued run from a notebook that was never run', async () => {
    // Kaggle leaves the status out when it is "queued", its first value.
    const queued = await (await setup()).call('run_status', { notebook: REF });
    expect(queued.json()).toMatchObject({ state: 'queued', hint: expect.stringContaining('GPU') });
    await client.close();
    const { call } = await setup({
      answers: {
        get_notebook_session_status: () => {
          throw new Error('No runs found for this kernel.');
        },
      },
    });
    const never = await call('run_status', { notebook: REF });
    expect(never.isError).toBeFalsy();
    expect(never.json().state).toBe('never_run');
  });

  describe('downloading', () => {
    let folder: string;
    beforeEach(() => void (folder = mkdtempSync(join(tmpdir(), 'kkh-'))));
    afterEach(() => rmSync(folder, { recursive: true, force: true }));

    it('asks before writing to the computer', async () => {
      const { call } = await setup({ answers, elicit: 'decline' });
      const r = await call('run_download', { notebook: REF, folder, files: ['out.txt'] });
      expect(r.text).toMatch(/^APPROVAL_DENIED/);
      expect(existsSync(join(folder, 'out.txt'))).toBe(false);
    });

    it('saves the chosen files and never replaces one', async () => {
      const { call } = await setup({ answers, elicit: 'accept' });
      const args = { notebook: REF, folder, files: ['out.txt'] };
      expect((await call('run_download', args)).isError).toBeFalsy();
      expect(readFileSync(join(folder, 'out.txt'), 'utf8')).toBe('file content');
      writeFileSync(join(folder, 'out.txt'), 'mine');
      expect((await call('run_download', args)).text).toContain('already exists');
      expect(readFileSync(join(folder, 'out.txt'), 'utf8')).toBe('mine');
    });

    it('refuses to write outside the folder', async () => {
      const { call } = await setup({ answers });
      const r = await call('run_download', { notebook: REF, folder, files: ['../../evil.txt'] });
      expect(r.isError).toBe(true);
      expect(existsSync(join(folder, '../../evil.txt'))).toBe(false);
    });
  });
});

describe('reading without Chrome', () => {
  it('returns the saved draft and says it cannot be edited', async () => {
    const r = (await (await setup()).call('notebook_read', { notebook: REF })).json();
    expect(r.via).toBe('official');
    expect(r.cells).toEqual([
      { number: 1, type: 'markdown', source: '# T\nx' },
      { number: 2, type: 'code', source: 'print(undefined_name)' },
    ]);
    expect(r.hint).toContain('notebook_open');
  });

  it('still reports the account in kkh_status', async () => {
    const { call } = await setup({
      answers: {
        get_accelerator_quota: () => ({
          gpu_quota: { time_used: '3600s', total_time_allowed: '108000s' },
          tpu_quota: { time_used: '0s', total_time_allowed: '72000s' },
        }),
      },
    });
    const r = await call('kkh_status');
    expect(r.isError).toBeFalsy();
    expect(r.json()).toMatchObject({
      chrome: 'not connected',
      quota: { gpu: '29 of 30 hours left', tpu: '20 of 20 hours left' },
    });
  });
});

describe('every other Kaggle tool', () => {
  it('finds tools and shows only the fields that matter', async () => {
    const r = (await (await setup()).call('kaggle_find_tool', { query: 'model' })).json();
    expect(r.tools.map((t: any) => t.name).sort()).toEqual(['create_model', 'get_model']);
    expect(r.tools[0].fields).toEqual({ slug: 'string' });
    expect(r.tools.find((t: any) => t.name === 'create_model').needs_approval).toBe(true);
    expect(r.tools.find((t: any) => t.name === 'get_model').needs_approval).toBe(false);
  });

  it('calls read-only tools freely, and asks for all others, even unknown "get" ones', async () => {
    const { call, calls } = await setup();
    expect(
      (await call('kaggle_call_tool', { name: 'get_model', request: { slug: 'x' } })).isError,
    ).toBeFalsy();
    for (const name of ['create_model', 'get_brand_new_thing']) {
      expect((await call('kaggle_call_tool', { name })).text).toMatch(/^APPROVAL_UNAVAILABLE/);
    }
    expect(calls.map((c) => c.name)).toEqual(['get_model']);
  });

  it('removes tokens from what it returns', async () => {
    const { call } = await setup({ answers: { get_model: () => ({ url: `https://x/${JWT}/f` }) } });
    expect((await call('kaggle_call_tool', { name: 'get_model' })).text).not.toContain('eyJ');
  });
});

describe('linting', () => {
  it('sees across cells, skips magics, and points at the cell and line', () => {
    const found = lintCells([
      { type: 'code', source: 'import os\n%matplotlib inline\nx = 1' },
      { type: 'markdown', source: 'not python (' },
      { type: 'code', source: '\nprint(x, y)' },
    ]);
    return expect(found).resolves.toEqual([
      expect.objectContaining({ cell: 1, line: 1, code: 'F401' }),
      expect.objectContaining({ cell: 3, line: 2, code: 'F821' }),
    ]);
  });

  it('still checks the rest when one cell does not parse', async () => {
    const found = await lintCells([
      { type: 'code', source: 'def f(:' },
      { type: 'code', source: 'print(y)' },
    ]);
    expect(found.some((f) => f.cell === 1)).toBe(true);
    expect(found).toContainEqual(expect.objectContaining({ cell: 2, code: 'F821' }));
  });
});
