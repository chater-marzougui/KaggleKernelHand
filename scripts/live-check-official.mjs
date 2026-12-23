// Checks the tools that work without Chrome, on a new private notebook. CPU only.
// Usage: node scripts/live-check-official.mjs
// It prints the notebook's name at the end, so you can delete it.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const cli = fileURLToPath(new URL('../packages/server/dist/cli.js', import.meta.url));
const client = new Client({ name: 'live-check-official', version: '1' });
await client.connect(
  new StdioClientTransport({ command: process.execPath, args: [cli], env: process.env }),
);
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args }, { timeout: 200_000 });
  const text = r.content[0].text;
  return { text, data: r.isError ? null : JSON.parse(text) };
};
let failures = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failures++;
  console.log(
    `${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${String(detail).slice(0, 300)})` : ''}`,
  );
};

const folder = mkdtempSync(join(tmpdir(), 'kkh-'));
const title = `kkh check ${Date.now().toString(36)}`;
let notebook;
try {
  const status = await call('kkh_status');
  check(
    'read the account quota',
    /hours left/.test(status.data?.quota?.gpu),
    status.data?.quota?.gpu ?? status.text,
  );

  const cells = [
    { type: 'markdown', source: '# Check' },
    {
      type: 'code',
      source:
        'import glob\nimport pandas as pd\n\nfiles = glob.glob("/kaggle/input/**/Iris.csv", recursive=True)',
    },
    {
      type: 'code',
      source:
        'rows = len(pd.read_csv(files[0]))\nprint("rows:", rows)\nopen("out.txt", "w").write(str(rows))',
    },
    { type: 'code', source: 'if rows < 0:\n    print(not_defined)' },
  ];
  const made = await call('notebook_create', { title, cells, datasets: ['uciml/iris'] });
  notebook = made.data?.notebook;
  check(
    'create a private notebook',
    Boolean(notebook) && !made.data.not_attached,
    notebook ?? made.text,
  );
  if (!notebook) throw new Error('Cannot continue without a notebook.');

  const twice = await call('notebook_create', { title, cells });
  check('refuse a title that is taken', twice.text.startsWith('KAGGLE_ERROR'), twice.text);

  const read = await call('notebook_read', { notebook });
  check(
    'read it without opening Chrome',
    read.data?.via === 'official' && read.data.cells.length === 4,
    read.data?.via ?? read.text,
  );
  const lint = await call('notebook_lint', { notebook });
  check(
    'find the undefined name',
    lint.data?.findings.length === 1 && lint.data.findings[0].code === 'F821',
    JSON.stringify(lint.data?.findings ?? lint.text),
  );

  const run = await call('notebook_run_all', { notebook, timeout_minutes: 10 });
  check(
    'start a full run',
    run.data?.version >= 2,
    run.data ? `version ${run.data.version}` : run.text,
  );
  let state;
  const started = Date.now();
  do {
    await new Promise((r) => setTimeout(r, 5000));
    state = await call('run_status', { notebook });
  } while (!/complete|error|cancel/.test(state.data?.state) && Date.now() - started < 400_000);
  check(
    'finish, with the data still attached',
    state.data?.state === 'complete' && /rows: 150/.test(state.data.log),
    `${Math.round((Date.now() - started) / 1000)}s, ${state.data?.state}, ${state.data?.log ?? state.text}`,
  );
  check('show no signed addresses', !/eyJ|kaggleusercontent/.test(state.text));
  const down = await call('run_download', { notebook, folder, files: ['out.txt'] });
  check(
    'download the result',
    Boolean(down.data) && readFileSync(join(folder, 'out.txt'), 'utf8') === '150',
    down.data ? '' : down.text,
  );

  const [userName, kernelSlug] = notebook.split('/');
  const info = await call('kaggle_call_tool', {
    name: 'get_notebook_info',
    request: { userName, kernelSlug },
  });
  const m = info.data?.result?.metadata;
  check(
    'keep its settings after the run',
    m?.is_private === true && m.dataset_data_sources?.[0] === 'uciml/iris' && !m.enable_internet,
    JSON.stringify({
      private: m?.is_private,
      data: m?.dataset_data_sources,
      internet: m?.enable_internet,
    }),
  );
  const list = await call('notebook_list', { search: title });
  check(
    'find it in the list',
    list.data?.notebooks.some((n) => n.notebook === notebook),
  );
  const found = await call('kaggle_find_tool', { query: 'submit competition' });
  check(
    'find the submission tool',
    found.data?.tools.some((t) => t.name === 'submit_to_competition' && t.needs_approval),
  );
} catch (e) {
  failures++;
  console.log(`STOPPED  ${e.message}`);
} finally {
  rmSync(folder, { recursive: true, force: true });
  await client.close();
}
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll checks passed.');
if (notebook) console.log(`Notebook to delete: ${notebook}`);
process.exitCode = failures ? 1 : 0;
