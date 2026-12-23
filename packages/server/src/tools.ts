import { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { APPROVAL_MS, KkhError, type Method } from '@kkh/protocol';
import type { BrowserLink } from './browserLink';
import { runKaggleCli, type RunCli } from './cliRunner';
import { registerDataTools } from './dataTools';
import { lintCells } from './lint';
import { Official } from './official';
import { notebookName as notebook, readDraft, registerOfficialTools } from './officialTools';
import { UNTRUSTED, reply } from './results';

export const VERSION = '0.1.0';

const cell = z.string().describe('Cell handle from notebook_read, such as "kqz.3"');
const hash = z.string().describe('Hash of the cell from when you last read it');
const after = z.string().describe('Cell handle to place it after, or "start" or "end"');
const source = z.string();
const wait = z
  .number()
  .int()
  .min(1)
  .max(120)
  .default(30)
  .describe('How long to wait for the run to finish. It keeps running after that.');

const operation = z.discriminatedUnion('op', [
  z.object({ op: z.literal('insert'), after, type: z.enum(['code', 'markdown']), source }),
  z.object({ op: z.literal('replace'), cell, hash, source }),
  z.object({ op: z.literal('move'), cell, hash, after }),
  z.object({ op: z.literal('delete'), cell, hash }),
]);

const NOT_SAVED =
  'Some edits have not been saved by Kaggle after 40 seconds. Ask the user to click the notebook tab, and not to close or reload it, then check again.';

const READ = { readOnlyHint: true, openWorldHint: true };

const hoursLeft = (q: any): string | undefined => {
  const hours = (v: unknown) => Math.round((parseFloat(String(v)) / 3600) * 10) / 10;
  if (!q?.total_time_allowed) return undefined;
  const total = hours(q.total_time_allowed);
  return `${Math.round((total - hours(q.time_used ?? '0s')) * 10) / 10} of ${total} hours left`;
};

export function createServer(
  link: BrowserLink,
  official = new Official(),
  runCli: RunCli = runKaggleCli,
): McpServer {
  const server = new McpServer(
    { name: 'kagglekernelhand', version: VERSION },
    {
      instructions:
        "Works with the user's Kaggle notebooks. Start with kkh_status. For live, cell-by-cell work use notebook_open, then notebook_read, notebook_edit and cell_run. " +
        'With Chrome closed, use notebook_create, notebook_run_all and run_status. For anything else on Kaggle, use kaggle_find_tool. ' +
        "Edits need the hash from your last read, so the user's own typing is never overwritten. " +
        'Kaggle saves edits by itself within about 31 seconds: before saying work is saved, call kkh_status with wait_for_save and check that nothing is pending or unknown.',
    },
  );

  /** Sends one request to the extension. */
  const ask = async (
    method: Method,
    params: Record<string, unknown>,
    timeoutMs: number,
    extra: object = {},
  ): Promise<Record<string, any>> => {
    // The extension looks for new servers every 30 seconds.
    await link.waitForExtension(35_000);
    const result = (await link.request(method, params, timeoutMs)) as Record<string, any>;
    return { via: 'live', ...result, ...extra };
  };
  const live = (...args: Parameters<typeof ask>) => reply(() => ask(...args));

  /** Reads the open notebook, or its saved draft when it is not open. */
  const readAnywhere = async (ref: string) => {
    try {
      return await ask('read', { ref }, 20_000);
    } catch (e) {
      const { code } = KkhError.from(e);
      if (code !== 'EXTENSION_NOT_CONNECTED' && code !== 'NOTEBOOK_NOT_OPEN') throw e;
      const { cells } = await readDraft(official, ref);
      return {
        via: 'official',
        cells,
        hint: 'This is the draft saved on Kaggle. To edit or run single cells, call notebook_open.',
      };
    }
  };

  server.registerTool(
    'kkh_status',
    {
      description:
        'Show the Kaggle notebooks open in Chrome, which ones you may use, their session and accelerator, and whether edits are saved.',
      inputSchema: z.object({
        wait_for_save: z
          .boolean()
          .default(false)
          .describe('Wait up to 42 seconds for pending edits to be saved'),
      }),
      annotations: READ,
    },
    ({ wait_for_save }) =>
      reply(async () => {
        const [chrome, quota] = await Promise.allSettled([
          ask('status', { waitForSave: wait_for_save }, 60_000),
          official.call('get_accelerator_quota'),
        ]);
        const q = quota.status === 'fulfilled' ? quota.value : null;
        const account = q
          ? { quota: { gpu: hoursLeft(q.gpu_quota), tpu: hoursLeft(q.tpu_quota) } }
          : { account_problem: KkhError.from((quota as PromiseRejectedResult).reason).message };
        if (chrome.status === 'rejected') {
          const error = KkhError.from(chrome.reason);
          return { chrome: 'not connected', problem: error.message, next: error.next, ...account };
        }
        const unsaved = chrome.value.notebooks?.some((n: any) => n.saves?.unknown > 0);
        return {
          chrome: 'connected',
          ...chrome.value,
          ...account,
          ...(unsaved && { advice: NOT_SAVED }),
        };
      }),
  );

  server.registerTool(
    'notebook_open',
    {
      description:
        'Open a Kaggle notebook in Chrome and connect to it. The user is asked the first time for each notebook. Does not start a session.',
      inputSchema: z.object({ notebook }),
    },
    ({ notebook }) => live('open', { ref: notebook }, APPROVAL_MS + 80_000),
  );

  server.registerTool(
    'notebook_read',
    {
      description:
        'Read every cell of a notebook. If it is open in Chrome you get handles and hashes for editing, and shortened output; read again after the page is reloaded. If not, you get the draft saved on Kaggle.',
      inputSchema: z.object({ notebook }),
      annotations: READ,
    },
    ({ notebook }) => reply(async () => ({ ...(await readAnywhere(notebook)), note: UNTRUSTED })),
  );

  server.registerTool(
    'notebook_edit',
    {
      description:
        "Insert, replace, move or delete cells in an open notebook. The batch is refused as a whole if a cell changed since you read it. Returns the new handles and hashes. Deletions happen last, one per second; deleting more than five of the user's cells needs their approval.",
      inputSchema: z.object({ notebook, operations: z.array(operation).min(1).max(100) }),
    },
    ({ notebook, operations }) =>
      live('edit', { ref: notebook, ops: operations }, APPROVAL_MS + 160_000, { saved: 'pending' }),
  );

  server.registerTool(
    'cell_run',
    {
      description:
        'Run code cells in order in the live session and return their output. Stops at the first error. A cell still running when the wait ends has status "running": follow it with cell_output.',
      inputSchema: z.object({
        notebook,
        cells: z.array(cell).min(1).max(100),
        wait_seconds: wait,
      }),
    },
    ({ notebook, cells, wait_seconds }) =>
      live(
        'run',
        { ref: notebook, cells, waitMs: wait_seconds * 1000 },
        wait_seconds * 1000 + 20_000,
        {
          note: UNTRUSTED,
        },
      ),
  );

  server.registerTool(
    'cell_output',
    {
      description:
        "Get a cell's current output and run status, page through long output with offset, or fetch one image by its index.",
      inputSchema: z.object({
        notebook,
        cell,
        offset: z.number().int().min(0).optional().describe('Character to start from'),
        image: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe('Index of an image listed in the output'),
      }),
      annotations: READ,
    },
    ({ notebook, ...rest }) =>
      live('output', { ref: notebook, ...rest }, 20_000, { note: UNTRUSTED }),
  );

  server.registerTool(
    'code_run',
    {
      description:
        'Run Python in the live session without adding a cell, for quick checks. Shares variables with the notebook. Use a cell for anything slow, because output after the wait is lost.',
      inputSchema: z.object({ notebook, code: z.string().min(1), wait_seconds: wait }),
    },
    ({ notebook, code, wait_seconds }) =>
      live(
        'exec',
        { ref: notebook, code, waitMs: wait_seconds * 1000 },
        wait_seconds * 1000 + 20_000,
        {
          note: UNTRUSTED,
        },
      ),
  );

  server.registerTool(
    'kernel_control',
    {
      description:
        "Interrupt running code, or restart the kernel. A restart loses all variables and needs the user's approval.",
      inputSchema: z.object({ notebook, action: z.enum(['interrupt', 'restart']) }),
    },
    ({ notebook, action }) => live('kernel', { ref: notebook, action }, APPROVAL_MS + 60_000),
  );

  server.registerTool(
    'session_control',
    {
      description:
        "Start or stop the live Kaggle session of an open notebook. Starting takes about half a minute, and needs the user's approval if a GPU or TPU is selected. Stopping loses all variables.",
      inputSchema: z.object({ notebook, action: z.enum(['start', 'stop']) }),
    },
    ({ notebook, action }) => live('session', { ref: notebook, action }, APPROVAL_MS + 180_000),
  );

  server.registerTool(
    'notebook_lint',
    {
      description:
        'Check a notebook for mistakes such as undefined names, unused imports and syntax errors, without running it. Works across cells.',
      inputSchema: z.object({ notebook }),
      annotations: READ,
    },
    ({ notebook }) =>
      reply(async () => {
        const { via, cells } = await readAnywhere(notebook);
        const findings = (await lintCells(cells)).map((f) => ({
          ...f,
          cell: cells[f.cell - 1].cell ?? f.cell,
        }));
        return { via: 'local', read: via, findings };
      }),
  );

  registerOfficialTools(server, link, official);
  registerDataTools(server, link, official, runCli);
  return server;
}
