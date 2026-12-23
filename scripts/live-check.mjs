// Checks the live tools against a real notebook, then restores it. CPU only.
// Usage: node scripts/live-check.mjs owner/notebook
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const notebook = process.argv[2];
if (!notebook) throw new Error('Usage: node scripts/live-check.mjs owner/notebook');

const cli = fileURLToPath(new URL('../packages/server/dist/cli.js', import.meta.url));
const client = new Client({ name: 'live-check', version: '1' });
await client.connect(
  new StdioClientTransport({ command: process.execPath, args: [cli], env: process.env }),
);

const call = async (name, args = {}) => {
  const started = Date.now();
  const r = await client.callTool(
    { name, arguments: name === 'kkh_status' ? args : { notebook, ...args } },
    { timeout: 400_000 },
  );
  const text = r.content[0].text;
  return {
    failed: Boolean(r.isError),
    text,
    data: r.isError ? null : JSON.parse(text),
    image: r.content[1],
    seconds: ((Date.now() - started) / 1000).toFixed(1),
  };
};
let failures = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
const ours = () =>
  call('notebook_read').then((r) => r.data.cells.filter((c) => c.source.includes('kkh_check')));
const insert = (...sources) =>
  call('notebook_edit', {
    operations: sources.map((source) => ({ op: 'insert', after: 'end', type: 'code', source })),
  });

let startedSession = false;
let original;
try {
  const open = await call('notebook_open');
  check('open the notebook', !open.failed, open.failed ? open.text : `${open.seconds}s`);
  if (open.failed) throw new Error('Cannot continue without the notebook.');
  if (open.data.accelerator.toLowerCase() !== 'none') {
    throw new Error(`Accelerator is ${open.data.accelerator}. This check is CPU only.`);
  }
  original = JSON.stringify((await call('notebook_read')).data.cells.map((c) => c.source));

  if (open.data.session === 'off') {
    const early = await call('code_run', { code: '1' });
    check(
      'refuse to run without a session',
      early.text.startsWith('NO_SESSION'),
      early.text.slice(0, 40),
    );
    const start = await call('session_control', { action: 'start' });
    startedSession = !start.failed;
    check('start a CPU session', startedSession, start.failed ? start.text : `${start.seconds}s`);
    if (start.failed) throw new Error('Cannot continue without a session.');
  }

  const added = await insert('kkh_check = 41\nprint(kkh_chekc + 1)');
  const broken = added.data?.cells[0];
  check('insert a broken cell', !added.failed, added.failed ? added.text : broken.cell);
  let run = await call('cell_run', { cells: [broken.cell] });
  check(
    'see its error',
    run.data?.cells[0].output?.error?.startsWith('NameError'),
    run.data?.cells[0].output?.error ?? run.text,
  );
  const fixed = await call('notebook_edit', {
    operations: [
      {
        op: 'replace',
        cell: broken.cell,
        hash: broken.hash,
        source: 'kkh_check = 41\nprint(kkh_check + 1)',
      },
    ],
  });
  run = await call('cell_run', { cells: [broken.cell] });
  check('fix it and run it', run.data?.cells[0].output?.text.trim() === '42', `${run.seconds}s`);
  const old = await call('notebook_edit', {
    operations: [{ op: 'delete', cell: broken.cell, hash: broken.hash }],
  });
  check('refuse an edit based on old content', old.text.startsWith('CELL_CHANGED'));
  const direct = await call('code_run', { code: 'print(kkh_check)' });
  check('run code without a cell', direct.data?.output.text.trim() === '41');

  const more = await insert(
    '# kkh_check image\nimport matplotlib.pyplot as plt\nplt.plot([1, 3, 2])\nplt.show()',
    '# kkh_check slow\nimport time\nfor i in range(60):\n    print(i, flush=True)\n    time.sleep(1)',
  );
  const [plot, slow] = more.data.cells;
  run = await call('cell_run', { cells: [plot.cell], wait_seconds: 60 });
  const index = run.data?.cells[0].output?.images[0]?.index;
  const image = await call('cell_output', { cell: plot.cell, image: index ?? 0 });
  check(
    'fetch a plot as an image',
    image.image?.type === 'image' && image.image.data.length > 1000,
  );

  run = await call('cell_run', { cells: [slow.cell], wait_seconds: 3 });
  check(
    'get partial output of a long run',
    run.data?.cells[0].status === 'running' && run.data.cells[0].output?.text.startsWith('0'),
  );
  await call('kernel_control', { action: 'interrupt' });
  await new Promise((r) => setTimeout(r, 1500));
  const after = await call('cell_output', { cell: slow.cell });
  check(
    'interrupt it',
    after.data?.status === 'error' && /KeyboardInterrupt/.test(after.data.output.error),
  );

  const saved = await call('kkh_status', { wait_for_save: true });
  const mine = saved.data?.notebooks.find((n) => n.ref === notebook);
  check(
    'confirm the save',
    mine?.saves?.pending === 0 && mine.saves.unknown === 0,
    `${saved.seconds}s, ${JSON.stringify(mine?.saves)}`,
  );

  console.log('\n>>> Chrome will ask to restart the kernel. Press APPROVE.');
  const restart = await call('kernel_control', { action: 'restart' });
  const gone = await call('code_run', { code: 'print(kkh_check)' });
  check(
    'restart after approval',
    !restart.failed && /NameError/.test(gone.data?.output.error),
    restart.failed ? restart.text : `${restart.seconds}s`,
  );

  await insert(...[1, 2, 3].map((n) => `# kkh_check spare ${n}`));
  console.log('\n>>> Chrome will ask to delete 6 cells. Press DECLINE.');
  const cells = await ours();
  const many = await call('notebook_edit', {
    operations: cells.map((c) => ({ op: 'delete', cell: c.cell, hash: c.hash })),
  });
  check(
    'respect a refusal',
    many.text.startsWith('APPROVAL_DENIED') && (await ours()).length === cells.length,
    many.text.slice(0, 60),
  );
} catch (e) {
  failures++;
  console.log(`STOPPED  ${e.message}`);
} finally {
  if (original) {
    for (let rest = await ours(); rest.length; rest = await ours()) {
      const r = await call('notebook_edit', {
        operations: rest.slice(0, 3).map((c) => ({ op: 'delete', cell: c.cell, hash: c.hash })),
      });
      if (r.failed) {
        console.log(r.text);
        break;
      }
    }
    const now = JSON.stringify((await call('notebook_read')).data?.cells.map((c) => c.source));
    check('restore the notebook', now === original);
    const saved = await call('kkh_status', { wait_for_save: true });
    const mine = saved.data?.notebooks.find((n) => n.ref === notebook);
    check('save the restored notebook', mine?.saves?.pending === 0 && mine.saves.unknown === 0);
  }
  if (startedSession)
    check('stop the session', !(await call('session_control', { action: 'stop' })).failed);
  await client.close();
}
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll checks passed.');
process.exitCode = failures ? 1 : 0;
