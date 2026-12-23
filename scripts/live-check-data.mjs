// Goes from a local folder to a dataset to a notebook that uses it. CPU only.
// Usage: node scripts/live-check-data.mjs
// Makes one private dataset and one private notebook, and prints their names to delete.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const cli = fileURLToPath(new URL('../packages/server/dist/cli.js', import.meta.url));
const client = new Client({ name: 'live-check-data', version: '1' });
await client.connect(
  new StdioClientTransport({ command: process.execPath, args: [cli], env: process.env }),
);
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args }, { timeout: 600_000 });
  const text = r.content[0].text;
  return { text, data: r.isError ? null : JSON.parse(text) };
};
let failures = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failures++;
  console.log(
    `${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${String(detail).replace(/\s+/g, ' ').slice(0, 260)})` : ''}`,
  );
};
const press = (what) => console.log(`\n>>> In Chrome, press ${what}.`);
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

const folder = mkdtempSync(join(tmpdir(), 'kkh-live-'));
writeFileSync(join(folder, 'numbers.csv'), 'n\n1\n2\n3\n');
writeFileSync(join(folder, '.env'), 'NOT_A_REAL_SECRET=1');
mkdirSync(join(folder, 'more'));
writeFileSync(join(folder, 'more', 'extra.csv'), 'n\n10\n');
const id = Date.now().toString(36);
let dataset;
let notebook;
try {
  // Give the extension time to find this server, so questions appear in Chrome.
  const status = await call('kkh_status');
  check('connect to Chrome', status.data?.chrome === 'connected', status.data?.problem);
  if (status.data?.chrome !== 'connected') throw new Error('Chrome is needed for the approvals.');

  press('APPROVE to upload 2 files');
  const made = await call('dataset_create', { folder, title: `kkh data ${id}` });
  dataset = made.data?.dataset;
  check(
    'create a dataset, leaving out .env',
    made.data?.files === 2 && made.data.left_out.includes('.env'),
    made.text,
  );
  if (!dataset) throw new Error('Cannot continue without a dataset.');
  const [ownerSlug, datasetSlug] = dataset.split('/');
  const ready = async () => {
    for (let i = 0; i < 30; i++) {
      const s = await call('kaggle_call_tool', {
        name: 'get_dataset_status',
        request: { ownerSlug, datasetSlug },
      });
      if (/ready/i.test(s.text)) return true;
      await pause(4000);
    }
    return false;
  };
  check('Kaggle finishes processing it', await ready());

  writeFileSync(join(folder, 'numbers.csv'), 'n\n1\n2\n3\n4\n');
  press('APPROVE to upload a new version');
  const updated = await call('dataset_update', { dataset, folder, notes: 'one more row' });
  check('update the dataset', Boolean(updated.data), updated.data ? '' : updated.text);
  await pause(20_000); // the old version still counts as ready at first
  check('Kaggle finishes the new version', await ready());

  const code =
    'import glob\nimport pandas as pd\n\nfiles = sorted(glob.glob("/kaggle/input/**/*.csv", recursive=True))\nprint([f.split("/")[-1] for f in files], "total", sum(pd.read_csv(f)["n"].sum() for f in files if "Iris" not in f))';
  const nb = await call('notebook_create', {
    title: `kkh uses data ${id}`,
    cells: [{ type: 'code', source: code }],
    datasets: [dataset],
  });
  notebook = nb.data?.notebook;
  check(
    'create a notebook with the dataset attached',
    Boolean(notebook) && !nb.data.not_attached,
    nb.text,
  );
  await call('notebook_run_all', { notebook, timeout_minutes: 10 });
  let run;
  for (let i = 0; i < 60; i++) {
    await pause(5000);
    run = await call('run_status', { notebook });
    if (/complete|error|cancel/.test(run.data?.state)) break;
  }
  check(
    'run it on the updated data',
    /total 20/.test(run.data?.log),
    run.data?.log ?? run.data?.state,
  );

  press('APPROVE to let agents use the new notebook');
  const open = await call('notebook_open', { notebook });
  check('open it live', open.data?.session === 'off', open.text);
  press('TURN ON for internet');
  const off = await call('environment_set', { notebook, internet: true });
  check('turn internet on', off.data?.internet === true, off.text);
  press('APPROVE to turn on a GPU (no session is started, so no quota is used)');
  const gpu = await call('environment_set', { notebook, accelerator: 'gpu_t4x2' });
  check('choose a GPU', /T4/.test(gpu.data?.accelerator), gpu.text);
  const seen = await call('kkh_status');
  check(
    'the status shows the GPU',
    /T4/.test(seen.data?.notebooks.find((n) => n.ref === notebook)?.accelerator),
  );
  const none = await call('environment_set', { notebook, accelerator: 'none', internet: false });
  check(
    'set both back',
    none.data?.accelerator === 'None' && none.data.internet === false,
    none.text,
  );

  const before = await call('notebook_inputs', { notebook, action: 'list' });
  check('list attached data', before.data?.attached.length === 1, before.text);
  const iris = await call('notebook_inputs', {
    notebook,
    action: 'attach',
    kind: 'dataset',
    name: 'uciml/iris',
  });
  check('attach another dataset', iris.data?.added === 'Iris Species', iris.text);
  const twice = await call('notebook_inputs', {
    notebook,
    action: 'attach',
    kind: 'dataset',
    name: 'uciml/iris',
  });
  check('notice it is already attached', twice.data?.already === true, twice.text);
  if (iris.data) {
    const gone = await call('notebook_inputs', {
      notebook,
      action: 'detach',
      name: iris.data.added,
    });
    check('detach it', gone.data?.attached.length === 1, gone.text);
  }

  press('DECLINE for the Titanic submission');
  const submit = await call('competition_submit', {
    competition: 'titanic',
    message: 'kkh check, please decline',
    file: join(folder, 'numbers.csv'),
  });
  check('respect a declined submission', submit.text.startsWith('APPROVAL_DENIED'), submit.text);
} catch (e) {
  failures++;
  console.log(`STOPPED  ${e.message}`);
} finally {
  rmSync(folder, { recursive: true, force: true });
  await client.close();
}
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll checks passed.');
console.log(`To delete: notebook ${notebook ?? '-'}, dataset ${dataset ?? '-'}`);
process.exitCode = failures ? 1 : 0;
