/**
 * Runs in the page's own JavaScript world, inside Kaggle's Jupyter iframe.
 * Everything that depends on the shape of `window.jupyterapp` lives here.
 */
import { KkhError, type CellView, type EditOp, type OutputView } from '@kkh/protocol';
import { TEXT_LIMIT, imageAt, outputText, viewOutputs } from './outputs';

export type RunStatus = 'ok' | 'error' | 'running' | 'not_run';
export interface CellRun {
  cell: string;
  status: RunStatus;
  executionCount: number | null;
  output?: OutputView;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const PENDING = Symbol('pending');
const within = <T>(p: Promise<T>, ms: number): Promise<T | typeof PENDING> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(PENDING), ms);
    p.then(resolve, reject).finally(() => clearTimeout(timer));
  });

/** Detects changes; not a security feature. */
function hashOf(s: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

const newPageId = () =>
  [...crypto.getRandomValues(new Uint8Array(3))]
    .map((n) => String.fromCharCode(97 + (n % 26)))
    .join('');

const invalid = (message: string, next = 'Correct the request and try again.') =>
  new KkhError('INVALID_REQUEST', message, next);

export function createNotebookAdapter(win: any, { deleteGapMs = 1000 } = {}) {
  const pageId = newPageId();
  const numbers = new Map<string, number>();
  const running = new Set<string>();
  const failed = new Set<string>();
  /** Goes up with every change made here, so saves are tracked only for real changes. */
  let revision = 0;
  let editing: Promise<unknown> = Promise.resolve();

  const panel = () => win.jupyterapp?.shell?.currentWidget;
  const probe = (): boolean => {
    const nb = panel()?.content;
    return Array.isArray(nb?.widgets) && typeof nb?.model?.sharedModel?.insertCell === 'function';
  };
  const notebook = () => {
    if (!probe()) {
      throw new KkhError(
        'KAGGLE_UI_CHANGED',
        "Kaggle's notebook editor is not ready, or has changed in a way this version does not support.",
        'Wait a few seconds and try once more. If it still fails, tell the user the live tools need an update.',
      );
    }
    return panel().content;
  };
  const shared = () => notebook().model.sharedModel;
  const widgets = (): any[] => notebook().widgets;

  const handleOf = (id: string) => {
    if (!numbers.has(id)) numbers.set(id, numbers.size + 1);
    return `${pageId}.${numbers.get(id)}`;
  };
  const indexOf = (handle: string): number => {
    const index = widgets().findIndex((w) => handleOf(w.model.id) === handle);
    if (index < 0) {
      throw new KkhError(
        'STALE_HANDLE',
        `Cell "${handle}" does not exist any more: it was deleted, or the page was reloaded.`,
        'Call notebook_read and use the new cell handles.',
      );
    }
    return index;
  };

  const sourceOf = (w: any): string => w.model.sharedModel.getSource();
  const outputsOf = (w: any): any[] =>
    w.model.type === 'code' ? (w.model.sharedModel.getOutputs?.() ?? []) : [];
  const view = (w: any): CellView => ({
    cell: handleOf(w.model.id),
    hash: hashOf(sourceOf(w)),
    type: w.model.type,
    source: sourceOf(w),
    executionCount: w.model.executionCount ?? null,
    ...(outputsOf(w).length > 0 && { output: viewOutputs(outputsOf(w)) }),
  });

  const unchanged = (op: { cell: string; hash: string }): number => {
    const index = indexOf(op.cell);
    const source = sourceOf(widgets()[index]);
    if (hashOf(source) !== op.hash) {
      throw new KkhError(
        'CELL_CHANGED',
        `Cell "${op.cell}" has changed since you read it. Its content is now:\n${source}`,
        'Call notebook_read, take the new content into account, then edit again.',
      );
    }
    return index;
  };

  const kernel = () => {
    const k = panel()?.sessionContext?.session?.kernel;
    if (!k || k.connectionStatus !== 'connected' || k.status === 'dead') {
      throw new KkhError(
        'NO_SESSION',
        'No session is running for this notebook.',
        'Call session_control with action "start".',
      );
    }
    return k;
  };

  async function applyEdits(ops: EditOp[]): Promise<{ cells: CellView[] }> {
    const changed = ops.flatMap((op) => ('cell' in op ? [op.cell] : []));
    if (new Set(changed).size !== changed.length) {
      throw invalid('A batch can change each cell only once.');
    }
    // Check everything first, so a refused batch changes nothing.
    for (const op of ops) {
      if ('hash' in op) unchanged(op);
      if ('after' in op && op.after !== 'start' && op.after !== 'end') indexOf(op.after);
      if (op.op === 'move' && op.after === op.cell) throw invalid('A cell cannot follow itself.');
    }

    const touched: string[] = [];
    // Cells placed after the same anchor keep the order they were given in.
    const lastAfter = new Map<string, string>();
    const position = (after: string): number => {
      const previous = lastAfter.get(after);
      if (previous) return indexOf(previous) + 1;
      if (after === 'start') return 0;
      if (after === 'end') return widgets().length;
      return indexOf(after) + 1;
    };

    for (const op of ops) {
      if (op.op === 'insert') {
        const at = position(op.after);
        shared().insertCell(at, { cell_type: op.type, source: op.source, metadata: {} });
        revision++;
        const handle = handleOf(widgets()[at].model.id);
        lastAfter.set(op.after, handle);
        touched.push(handle);
      } else if (op.op === 'replace') {
        const w = widgets()[indexOf(op.cell)];
        if (sourceOf(w) !== op.source) {
          w.model.sharedModel.setSource(op.source);
          revision++;
        }
        touched.push(op.cell);
      } else if (op.op === 'move') {
        const from = indexOf(op.cell);
        const before = position(op.after);
        const to = before > from ? before - 1 : before;
        if (to !== from) {
          shared().moveCell(from, to);
          revision++;
        }
        lastAfter.set(op.after, op.cell);
        touched.push(op.cell);
      }
    }

    // Kaggle shows a blocking box when several cells vanish at once.
    const deletions = ops.filter((op) => op.op === 'delete');
    for (const [i, op] of deletions.entries()) {
      if (i > 0) await sleep(deleteGapMs);
      try {
        shared().deleteCell(unchanged(op));
        revision++;
      } catch (e) {
        const error = KkhError.from(e);
        throw new KkhError(
          error.code,
          `${error.message}\n(${i} of ${deletions.length} deletions and all other changes were already made.)`,
          error.next,
        );
      }
    }
    return { cells: touched.map((h) => view(widgets()[indexOf(h)])) };
  }

  /** Starts one cell without moving the user off the cell they are on. */
  function start(index: number, id: string): Promise<boolean> {
    const nb = notebook();
    const before = nb.activeCellIndex;
    running.add(id);
    failed.delete(id);
    let done: Promise<boolean>;
    try {
      nb.deselectAll?.();
      nb.activeCellIndex = index;
      done = Promise.resolve(win.jupyterapp.commands.execute('notebook:run-cell'));
    } catch (e) {
      done = Promise.reject(e);
    }
    nb.activeCellIndex = before;
    return done
      .then(
        (ok) => ok !== false,
        () => false,
      )
      .then((ok) => {
        running.delete(id);
        if (!ok) failed.add(id);
        return ok;
      });
  }

  const statusOf = (id: string): RunStatus =>
    running.has(id) ? 'running' : failed.has(id) ? 'error' : 'ok';

  return {
    probe,

    read() {
      return { cells: widgets().map(view) };
    },

    /** Edits run one batch at a time. */
    edit(ops: EditOp[]) {
      const result = editing.then(() => applyEdits(ops));
      editing = result.catch(() => {});
      return result;
    },

    async run({ cells, waitMs }: { cells: string[]; waitMs: number }) {
      kernel();
      const ids = cells.map((handle) => {
        const model = widgets()[indexOf(handle)].model;
        if (model.type !== 'code') throw invalid(`Cell "${handle}" is not a code cell.`);
        return model.id as string;
      });
      const deadline = Date.now() + waitMs;
      const results: CellRun[] = [];
      let stopped = false;
      for (const [i, handle] of cells.entries()) {
        const id = ids[i]!;
        if (stopped) {
          results.push({ cell: handle, status: 'not_run', executionCount: null });
          continue;
        }
        if (!running.has(id)) {
          await within(start(indexOf(handle), id), Math.max(0, deadline - Date.now()));
        }
        const status = statusOf(id);
        const v = view(widgets()[indexOf(handle)]);
        results.push({
          cell: handle,
          status,
          executionCount: v.executionCount,
          ...(v.output && { output: v.output }),
        });
        stopped = status !== 'ok';
      }
      return { cells: results };
    },

    output({ cell, offset, image }: { cell: string; offset?: number; image?: number }) {
      const w = widgets()[indexOf(cell)];
      const outputs = outputsOf(w);
      const base = { cell, status: statusOf(w.model.id), output: viewOutputs(outputs) };
      if (image !== undefined) {
        const found = imageAt(outputs, image);
        if (!found) throw invalid(`Cell "${cell}" has no image ${image}.`);
        return { ...base, image: found };
      }
      if (offset !== undefined) {
        const text = outputText(outputs);
        const page = text.slice(offset, offset + TEXT_LIMIT);
        base.output = { ...base.output, text: page, truncated: offset + page.length < text.length };
      }
      return { ...base, image: undefined };
    },

    async exec({ code, waitMs }: { code: string; waitMs: number }) {
      const future = kernel().requestExecute({ code, stop_on_error: true });
      const outputs: any[] = [];
      future.onIOPub = (m: any) => {
        if (['stream', 'execute_result', 'display_data', 'error'].includes(m.header.msg_type)) {
          outputs.push({ output_type: m.header.msg_type, ...m.content });
        }
      };
      const reply: any = await within(future.done, waitMs);
      const status: RunStatus =
        reply === PENDING ? 'running' : reply.content.status === 'ok' ? 'ok' : 'error';
      return { status, output: viewOutputs(outputs) };
    },

    async kernel({ action }: { action: 'interrupt' | 'restart' }) {
      const k = kernel();
      if (action === 'interrupt') await k.interrupt();
      else {
        await k.restart();
        for (let i = 0; i < 60 && k.status !== 'idle'; i++) await sleep(500);
      }
      return { status: k.status as string };
    },

    state() {
      const k = panel()?.sessionContext?.session?.kernel;
      const meta = probe() ? shared().getMetadata?.('kaggle') : undefined;
      return {
        ready: probe(),
        revision,
        kernel: k?.connectionStatus === 'connected' ? (k.status as string) : null,
        accelerator: typeof meta?.accelerator === 'string' ? (meta.accelerator as string) : null,
      };
    },
  };
}

export type NotebookAdapter = ReturnType<typeof createNotebookAdapter>;
