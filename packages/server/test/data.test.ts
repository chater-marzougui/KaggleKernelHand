import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KkhError } from '@kkh/protocol';
import { createServer } from '../src/tools';

let folder: string;
let client: Client | undefined;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'kkh-data-'));
  writeFileSync(join(folder, 'train.csv'), 'a,b\n1,2\n');
});
afterEach(async () => {
  await client?.close();
  rmSync(folder, { recursive: true, force: true });
});

interface Options {
  approve?: boolean;
  official?: Record<string, (r: any) => unknown>;
  cli?: (args: string[]) => string;
}
async function setup({ approve = true, official = {}, cli }: Options = {}) {
  const asked: { title: string; action: string; details: string[] }[] = [];
  const sent: Record<string, string> = {};
  const runs: string[][] = [];
  const request = vi.fn(async (method: string, params: any) => {
    if (method !== 'approve') return { did: method, params };
    const details = [params.warning, ...params.facts.map((f: any) => `${f.label}: ${f.value}`)];
    asked.push({ ...params, details });
    return { approved: approve };
  });
  const denied = () => {
    throw new KkhError('KAGGLE_ERROR', "Permission 'datasets.get' was denied", '');
  };
  const answers: Record<string, (r: any) => unknown> = { get_dataset_info: denied, ...official };
  const runCli = async (args: string[]) => {
    runs.push(args);
    if (args[1] === 'view') return '- username: me\n';
    const at = args.indexOf('-p');
    if (args[1] === 'metadata') {
      // The CLI writes this shape, which it does not accept back.
      const info = {
        datasetSlug: 'my-data',
        title: 'My data',
        subtitle: '',
        description: 'Kept text',
      };
      const meta = { info: { ...info, licenses: [{ name: 'CC0-1.0' }] } };
      writeFileSync(join(args[at + 1]!, 'dataset-metadata.json'), JSON.stringify(meta));
      return 'Downloaded metadata';
    }
    if (at > 0) {
      for (const f of readdirSync(args[at + 1]!, { recursive: true }) as string[]) {
        try {
          sent[f.replaceAll('\\', '/')] = readFileSync(join(args[at + 1]!, f), 'utf8');
        } catch {
          // A folder.
        }
      }
    }
    return cli?.(args) ?? 'Your private Dataset is being created.';
  };
  const server = createServer(
    { request, connected: true, waitForExtension: async () => true } as any,
    { call: async (n: string, r: any) => answers[n]?.(r) ?? {}, tools: async () => [] } as any,
    runCli,
  );
  const [a, b] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 't', version: '1' });
  await Promise.all([server.connect(b as any), client.connect(a)]);
  const call = async (name: string, args: object) => {
    const r: any = await client!.callTool({ name, arguments: args as any });
    return { failed: Boolean(r.isError), text: r.content[0].text as string };
  };
  return { call, asked, sent, runs, request };
}

describe('live settings', () => {
  it('passes the accelerator and internet to the extension', async () => {
    const { call, request } = await setup();
    await call('environment_set', { notebook: 'me/nb', accelerator: 'gpu_t4x2', internet: true });
    expect(request).toHaveBeenCalledWith(
      'environment',
      { ref: 'me/nb', accelerator: 'gpu_t4x2', internet: true },
      expect.any(Number),
    );
    expect((await call('environment_set', { notebook: 'me/nb' })).failed).toBe(true);
  });

  it.each([
    ['dataset', 'uciml/iris', 'https://www.kaggle.com/datasets/uciml/iris', 'Dataset'],
    ['competition', 'titanic', 'https://www.kaggle.com/competitions/titanic', 'Competition'],
    ['notebook', 'me/nb2', 'https://www.kaggle.com/code/me/nb2', 'Notebook Output'],
  ])('attaches a %s by its exact address', async (kind, name, url, label) => {
    const { call, request } = await setup();
    await call('notebook_inputs', { notebook: 'me/nb', action: 'attach', kind, name });
    expect(request.mock.calls[0]![1]).toEqual({ ref: 'me/nb', action: 'attach', url, label });
  });

  it('refuses names that are not names', async () => {
    const { call, request } = await setup();
    for (const [kind, name] of [
      ['dataset', 'iris'],
      ['dataset', '../x/y'],
      ['competition', 'a/b'],
      ['notebook', 'me/nb?x'],
    ]) {
      const r = await call('notebook_inputs', { notebook: 'me/nb', action: 'attach', kind, name });
      expect(r.failed).toBe(true);
    }
    expect(request).not.toHaveBeenCalled();
  });
});

describe('creating a dataset', () => {
  it('asks, then uploads a private copy without touching the folder', async () => {
    mkdirSync(join(folder, 'images'));
    writeFileSync(join(folder, 'images', 'a.txt'), 'img');
    const { call, asked, sent, runs } = await setup();
    const r = await call('dataset_create', { folder, title: 'My data' });
    expect(JSON.parse(r.text)).toMatchObject({ dataset: 'me/my-data', private: true, files: 2 });
    expect(asked[0]!.title).toContain('Upload 2 files');
    expect(asked[0]!.action).toBe('Upload 2 files');
    expect(asked[0]!.details.join('\n')).toContain('images/a.txt');
    expect(sent['train.csv']).toBe('a,b\n1,2\n');
    expect(sent['images/a.txt']).toBe('img');
    expect(JSON.parse(sent['dataset-metadata.json']!)).toMatchObject({
      id: 'me/my-data',
      title: 'My data',
    });
    const args = runs.find((a) => a[1] === 'create')!;
    expect(args).not.toContain('-u');
    expect(args).not.toContain('--public');
    expect(readdirSync(folder).sort()).toEqual(['images', 'train.csv']);
    expect(existsSync(args[args.indexOf('-p') + 1]!)).toBe(false);
  });

  it('never sends credentials, hidden files or dependency folders, and says so', async () => {
    const secrets = [
      '.env',
      'kaggle.json',
      'access_token',
      'server.pem',
      'credentials.json',
      'prod.env',
      'service-account.json',
      'putty.ppk',
      'id_rsa',
    ];
    for (const f of secrets) writeFileSync(join(folder, f), 'SECRET');
    for (const d of ['.git', 'node_modules', '__pycache__']) {
      mkdirSync(join(folder, d));
      writeFileSync(join(folder, d, 'x'), 'SECRET');
    }
    const { call, sent, asked } = await setup();
    const r = await call('dataset_create', { folder, title: 'My data' });
    expect(Object.values(sent)).not.toContain('SECRET');
    expect(JSON.parse(r.text).left_out).toEqual(expect.arrayContaining([...secrets, '.git/']));
    expect(asked[0]!.details.join('\n')).toContain('Left out');
  });

  it('sends nothing when the user declines', async () => {
    const { call, runs } = await setup({ approve: false });
    expect((await call('dataset_create', { folder, title: 'My data' })).text).toMatch(
      /^APPROVAL_DENIED/,
    );
    expect(runs.some((a) => a[1] === 'create')).toBe(false);
  });

  it('refuses a name that is taken, before asking', async () => {
    const { call, asked } = await setup({ official: { get_dataset_info: () => ({ ref: 'x' }) } });
    const r = await call('dataset_create', { folder, title: 'My data' });
    expect(r.text).toContain('already exists');
    expect(asked).toEqual([]);
  });

  it('refuses an empty or missing folder', async () => {
    const { call } = await setup();
    rmSync(join(folder, 'train.csv'));
    expect((await call('dataset_create', { folder, title: 'My data' })).text).toContain('no files');
    const missing = await call('dataset_create', { folder: join(folder, 'no'), title: 'My data' });
    expect(missing.text).toMatch(/^INVALID_REQUEST/);
  });

  it('reports a failure the CLI prints without an error code', async () => {
    const { call } = await setup({ cli: () => 'Dataset creation error: title is taken' });
    const r = await call('dataset_create', { folder, title: 'My data' });
    expect(r.failed).toBe(true);
    expect(r.text).toContain('title is taken');
  });
});

describe('updating a dataset', () => {
  it('warns that only these files remain, and keeps the description', async () => {
    const { call, asked, sent } = await setup({
      official: { get_dataset_info: () => ({ ref: 'x' }) },
      cli: () => 'Dataset version is being created. Please check progress at x',
    });
    const r = await call('dataset_update', { dataset: 'me/my-data', folder, notes: 'more rows' });
    expect(r.failed).toBe(false);
    expect(asked[0]!.details.join('\n')).toContain('only these files');
    expect(JSON.parse(sent['dataset-metadata.json']!)).toEqual({
      id: 'me/my-data',
      title: 'My data',
      description: 'Kept text',
      licenses: [{ name: 'CC0-1.0' }],
    });
  });

  it("refuses someone else's dataset", async () => {
    const { call, asked } = await setup();
    const r = await call('dataset_update', { dataset: 'other/data', folder, notes: 'x' });
    expect(r.failed).toBe(true);
    expect(asked).toEqual([]);
  });
});

describe('submitting to a competition', () => {
  const today = new Date().toISOString();
  const official = {
    get_competition: () => ({
      title: 'Titanic',
      max_daily_submissions: 10,
      user_has_entered: true,
    }),
    search_competition_submissions: () => ({
      submissions: [{ date: today }, { date: today }, { date: '2024-02-16T15:41:11.323Z' }],
    }),
  };
  const ok = () => 'Successfully submitted to Titanic';

  it('shows what is sent and how many submissions are left', async () => {
    const { call, asked, runs } = await setup({ official, cli: ok });
    const file = join(folder, 'train.csv');
    const r = await call('competition_submit', { competition: 'titanic', message: 'first', file });
    expect(r.failed).toBe(false);
    const text = [asked[0]!.title, ...asked[0]!.details].join('\n');
    expect(text).toContain('Titanic');
    expect(text).toContain(file);
    expect(text).toContain('8 of 10');
    expect(runs.at(-1)).toEqual([
      'competitions',
      'submit',
      'titanic',
      '-f',
      file,
      '-m',
      'first',
      '-q',
    ]);
  });

  it('never submits a credential or hidden file', async () => {
    const { call, asked } = await setup({ official, cli: ok });
    for (const name of ['id_rsa', '.env', 'kaggle.json']) {
      const file = join(folder, name);
      writeFileSync(file, 'SECRET');
      const r = await call('competition_submit', { competition: 'titanic', message: 'm', file });
      expect(r.text).toMatch(/^INVALID_REQUEST/);
    }
    expect(asked).toEqual([]);
  });

  it('submits a notebook version', async () => {
    const { call, runs } = await setup({ official, cli: ok });
    const from = { notebook: 'me/nb', version: 3, output_file: 'submission.csv' };
    await call('competition_submit', { competition: 'titanic', message: 'm', ...from });
    expect(runs.at(-1)).toEqual([
      'competitions',
      'submit',
      'titanic',
      '-f',
      'submission.csv',
      '-k',
      'me/nb',
      '-v',
      '3',
      '-m',
      'm',
      '-q',
    ]);
  });

  it.each([
    ['not joined', { user_has_entered: false, max_daily_submissions: 10 }, 'join'],
    ['none left', { user_has_entered: true, max_daily_submissions: 2 }, 'No submissions left'],
  ])('stops before asking when %s', async (_n, info, message) => {
    const { call, asked, runs } = await setup({
      official: { ...official, get_competition: () => info },
    });
    const file = join(folder, 'train.csv');
    const r = await call('competition_submit', { competition: 'titanic', message: 'm', file });
    expect(r.text).toContain(message);
    expect(asked).toEqual([]);
    expect(runs).toEqual([]);
  });

  it('needs a file or a notebook, not both or neither', async () => {
    const { call, asked } = await setup({ official });
    const base = { competition: 'titanic', message: 'm' };
    expect((await call('competition_submit', base)).failed).toBe(true);
    const both = { ...base, file: join(folder, 'train.csv'), notebook: 'me/nb', version: 1 };
    expect((await call('competition_submit', both)).failed).toBe(true);
    expect(asked).toEqual([]);
  });
});
