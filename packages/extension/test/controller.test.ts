import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Controller, type Browser } from '../src/controller';

const REF = 'me/my-notebook';

function setup({ allowed = [REF], open = [REF], approve = true, shown = true } = {}) {
  let list = [...allowed];
  let tabs = open.map((ref, i) => ({ tabId: i + 1, ref, title: ref }));
  const state = {
    ready: true,
    kernel: 'idle' as string | null,
    accelerator: 'none' as string | null,
    revision: 0,
  };
  const edit = { run: () => void state.revision++, result: undefined as unknown };
  /** What the Kaggle page shows, which can differ from what the notebook file says. */
  const onPage = { accelerator: null as string | null };
  const saves = { pending: 0, unknown: 0, lastSavedAt: null as number | null };
  const calls: string[] = [];
  const asked: string[] = [];
  const shown_: any[] = [];
  const browser: Browser = {
    notebooks: async () => tabs,
    show: async (tabId) => void calls.push(`show ${tabId}`),
    openTab: async (ref) => {
      tabs = [...tabs, { tabId: 99, ref, title: ref }];
      return 99;
    },
    call: async (_tab, target, method) => {
      calls.push(`${target}.${method}`);
      if (method === 'state') return { ...state };
      if (method === 'everShown') return shown;
      if (method === 'environment') return { accelerator: onPage.accelerator, internet: true };
      if (method === 'shownAccelerator') return onPage.accelerator;
      if (method === 'saveState') return { ...saves };
      if (method === 'sessionRunning') return state.kernel !== null;
      if (method === 'session') state.kernel = 'idle';
      if (method === 'edit') {
        edit.run();
        if (edit.result) return edit.result;
      }
      return { did: method };
    },
    approve: async (r) => {
      asked.push(r.title);
      shown_.push(r);
      return approve;
    },
    allowed: async () => list,
    allow: async (ref) => void (list = [...list, ref]),
  };
  return {
    c: new Controller(browser),
    shown: shown_,
    onPage,
    state,
    saves,
    calls,
    asked,
    edit,
    allowed: () => list,
  };
}

const code = (c: string) => expect.objectContaining({ code: c });
const deletions = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ op: 'delete', cell: `abc.${i}`, hash: 'h' }));

describe('which notebooks', () => {
  it('refuses a notebook the user has not allowed, without touching it', async () => {
    const { c, calls } = setup({ allowed: [] });
    for (const m of ['read', 'edit', 'run', 'output', 'exec', 'kernel', 'session'] as const) {
      await expect(c.handle(m, { ref: REF, ops: [] }, 's1')).rejects.toEqual(
        code('NOTEBOOK_NOT_OPEN'),
      );
    }
    expect(calls).toEqual([]);
  });

  it('asks once to open a notebook, then remembers', async () => {
    const { c, asked, allowed } = setup({ allowed: [], open: [] });
    await c.handle('open', { ref: REF }, 's1');
    await c.handle('open', { ref: REF }, 's1');
    expect(asked).toHaveLength(1);
    expect(allowed()).toEqual([REF]);
  });

  it('does nothing when the user declines', async () => {
    const { c, calls, allowed } = setup({ allowed: [], open: [], approve: false });
    await expect(c.handle('open', { ref: REF }, 's1')).rejects.toEqual(code('APPROVAL_DENIED'));
    expect(allowed()).toEqual([]);
    expect(calls).toEqual([]);
  });

  it.each(['', 'nb', 'a/b/c', '../settings/x', 'a/b?x=1', 'a/b#c', 'javascript:alert(1)/x'])(
    'refuses the name %j',
    async (ref) => {
      await expect(setup().c.handle('open', { ref }, 's1')).rejects.toEqual(
        code('INVALID_REQUEST'),
      );
    },
  );

  it('tells an allowed notebook that is closed apart, and lists only what is open', async () => {
    const { c } = setup({ open: [] });
    await expect(c.handle('read', { ref: REF }, 's1')).rejects.toEqual(code('NOTEBOOK_NOT_OPEN'));
    expect(await c.handle('status', {}, 's1')).toEqual({ notebooks: [] });
  });

  it('does not reveal the state of a notebook that is open but not allowed', async () => {
    const { c, calls } = setup({ allowed: [] });
    expect(await c.handle('status', {}, 's1')).toEqual({
      notebooks: [{ ref: REF, allowed: false }],
    });
    expect(calls).toEqual([]);
  });
});

describe('a notebook tab that was never shown', () => {
  // Kaggle does not autosave in such a tab.
  it.each([
    [false, true],
    [true, false],
  ])('shown before: %s, brought to the front on open: %s', async (shown, expected) => {
    const { c, calls } = setup({ shown });
    await c.handle('open', { ref: REF }, 's1');
    expect(calls.includes('show 1')).toBe(expected);
  });
});

describe('approval', () => {
  it.each([
    [5, 0],
    [6, 1],
  ])('deleting %i cells asks %i times', async (n, times) => {
    const { c, asked, calls } = setup();
    await c.handle('edit', { ref: REF, ops: deletions(n) }, 's1');
    expect(asked).toHaveLength(times);
    expect(calls).toContain('notebook.edit');
  });

  it('cannot be avoided by deleting a few cells at a time', async () => {
    const { c, asked } = setup();
    const remove = (from: number, n: number) =>
      c.handle('edit', { ref: REF, ops: deletions(from + n).slice(from) }, 's1');
    await remove(0, 3);
    await remove(3, 2);
    expect(asked).toEqual([]);
    await remove(5, 1);
    expect(asked).toEqual(['Delete 1 more cell?']);
    await remove(6, 5); // approved, so the count starts again
    expect(asked).toHaveLength(1);
  });

  it('does not count deletions that were refused', async () => {
    const { c, asked, edit, state } = setup();
    edit.run = () => {
      throw new Error('CELL_CHANGED');
    };
    await c.handle('edit', { ref: REF, ops: deletions(5) }, 's1').catch(() => {});
    edit.run = () => void state.revision++;
    await c.handle('edit', { ref: REF, ops: deletions(5) }, 's1');
    expect(asked).toEqual([]);
  });

  it('counts deletions already under way, so they cannot be raced', async () => {
    const { c, asked } = setup();
    await Promise.all([
      c.handle('edit', { ref: REF, ops: deletions(5) }, 's1'),
      c.handle('edit', { ref: REF, ops: deletions(10).slice(5) }, 's1'),
    ]);
    expect(asked).toHaveLength(1);
  });

  it('does not count cells the agent added itself', async () => {
    const { c, asked, edit } = setup();
    const add = { op: 'insert', after: 'end', type: 'code', source: '' };
    const cells = deletions(12).map((d) => ({ cell: d.cell }));
    edit.result = { cells };
    await c.handle('edit', { ref: REF, ops: cells.map(() => add) }, 's1');
    edit.result = undefined;
    await c.handle('edit', { ref: REF, ops: deletions(12) }, 's1');
    expect(asked).toEqual([]);
    // Five of the user's cells are still free, and only those are counted.
    await c.handle('edit', { ref: REF, ops: deletions(17) }, 's1');
    expect(asked).toEqual([]);
    await c.handle('edit', { ref: REF, ops: deletions(18).slice(17) }, 's1');
    expect(asked).toEqual(['Delete 1 more cell?']);
  });

  it('asks before a restart but not an interrupt', async () => {
    const { c, asked } = setup();
    await c.handle('kernel', { ref: REF, action: 'interrupt' }, 's1');
    expect(asked).toHaveLength(0);
    await c.handle('kernel', { ref: REF, action: 'restart' }, 's1');
    expect(asked).toHaveLength(1);
  });

  it.each([
    ['None', 'none', 0],
    ['None', null, 0],
    ['GPU T4 x2', 'none', 1],
    ['GPU T4 x2', null, 1],
    [null, 'none', 1],
  ])('starting with %s on the page and %s in the file asks %i times', async (page, file, times) => {
    const { c, asked, state, onPage } = setup();
    Object.assign(state, { kernel: null, accelerator: file });
    onPage.accelerator = page;
    await c.handle('session', { ref: REF, action: 'start' }, 's1');
    expect(asked).toHaveLength(times);
  });

  it.each([
    [{ accelerator: 'gpu_t4x2' }, 1],
    [{ accelerator: 'tpu_v5e8' }, 1],
    [{ accelerator: 'none' }, 0],
    [{ internet: true }, 1],
    [{ internet: false }, 0],
    [{ accelerator: 'gpu_t4x2', internet: true }, 1],
  ])('changing the environment to %j asks %i times', async (change, times) => {
    const { c, asked, state, calls } = setup();
    state.kernel = null;
    await c.handle('environment', { ref: REF, ...change }, 's1');
    expect(asked).toHaveLength(times);
    expect(calls).toContain('page.setEnvironment');
  });

  it('does not change the environment under a running session', async () => {
    const { c, calls, asked } = setup();
    await expect(
      c.handle('environment', { ref: REF, accelerator: 'gpu_t4x2' }, 's1'),
    ).rejects.toEqual(code('INVALID_REQUEST'));
    expect(asked).toHaveLength(0);
    expect(calls).not.toContain('page.setEnvironment');
  });

  it('presses nothing when a GPU is declined', async () => {
    const { c, calls, state, onPage } = setup({ approve: false });
    state.kernel = null;
    onPage.accelerator = 'GPU T4 x2';
    await expect(c.handle('session', { ref: REF, action: 'start' }, 's1')).rejects.toEqual(
      code('APPROVAL_DENIED'),
    );
    expect(calls).not.toContain('page.session');
  });
});

describe('the record of what agents did', () => {
  const record = (o = {}) => {
    const s = setup(o);
    const events: { ref: string; text: string; ok: boolean }[] = [];
    s.c.onActivity = (e) => void events.push(e);
    return { ...s, events };
  };

  it('names each action in plain words, and leaves out mere looking', async () => {
    const { c, events } = record();
    const op = { op: 'insert', after: 'end', type: 'code', source: '' };
    await c.handle('status', {}, 's1');
    await c.handle('output', { ref: REF, cell: 'a' }, 's1');
    await c.handle('read', { ref: REF }, 's1');
    await c.handle('edit', { ref: REF, ops: [op, op] }, 's1');
    await c.handle('run', { ref: REF, cells: ['a'], waitMs: 1 }, 's1');
    await c.handle('kernel', { ref: REF, action: 'interrupt' }, 's1');
    expect(events.map((e) => e.text)).toEqual([
      'Read the notebook',
      'Made 2 changes',
      'Ran 1 cell',
      'Interrupted the code',
    ]);
    expect(events.every((e) => e.ok && e.ref === REF)).toBe(true);
  });

  it('records what failed or was declined as such', async () => {
    const { c, events } = record({ approve: false });
    await c.handle('kernel', { ref: REF, action: 'restart' }, 's1').catch(() => {});
    await c.handle('approve', { title: 'Upload 2 files?', facts: [] }, 's1');
    expect(events).toEqual([
      { ref: REF, text: 'You declined: Restart the kernel?', ok: false },
      { ref: '', text: 'You declined: Upload 2 files?', ok: false },
    ]);
  });

  it('knows when an agent is at work', async () => {
    const { c, edit } = record();
    const seen: boolean[] = [];
    c.onBusy = (b) => void seen.push(b);
    edit.run = () => void seen.push(c.busy);
    await c.handle('edit', { ref: REF, ops: deletions(1) }, 's1');
    expect(seen).toEqual([true, true, false]);
  });
});

describe('questions from the server', () => {
  it('keeps a badly formed question readable and within bounds', async () => {
    const { c, shown } = setup();
    const facts = Array.from({ length: 50 }, () => ({
      label: 'x'.repeat(500),
      value: 'y'.repeat(9000),
    }));
    await c.handle('approve', { title: 7, action: null, facts, tone: 'odd', warning: {} }, 's1');
    const [q] = shown;
    expect(q!.title).toBe('7');
    expect(q!.action).toBe('Approve');
    expect(q!.tone).toBe('normal');
    expect(q!.facts).toHaveLength(12);
    expect(q!.facts[0]!.value.length).toBeLessThanOrEqual(2000);
    expect(q!.facts[0]!.value).toContain('not all shown');
    expect(q!.warning).toBeUndefined();
  });

  it('shows them to the user and passes on the answer', async () => {
    for (const approve of [true, false]) {
      const { c, asked } = setup({ approve });
      const params = { title: 'Run on a GPU?', action: 'Run', facts: [] };
      const r = await c.handle('approve', params, 's1');
      expect(r).toEqual({ approved: approve });
      expect(asked).toEqual(['Run on a GPU?']);
    }
  });
});

it('describes the session plainly, as the page shows it', async () => {
  const { c, state, onPage } = setup();
  expect(await c.handle('open', { ref: REF }, 's1')).toEqual({
    ref: REF,
    session: 'idle',
    accelerator: 'none',
  });
  state.kernel = null;
  onPage.accelerator = 'GPU T4 x2';
  const { notebooks }: any = await c.handle('status', {}, 's1');
  expect(notebooks[0]).toEqual({
    ref: REF,
    allowed: true,
    session: 'off',
    accelerator: 'GPU T4 x2',
    saves: { pending: 0, unknown: 0, lastSavedAt: null },
  });
});

describe('edits', () => {
  const run = async (change: boolean, fail: boolean) => {
    const { c, calls, edit, state } = setup();
    edit.run = () => {
      if (change) state.revision++;
      if (fail) throw new Error('boom');
    };
    await c.handle('edit', { ref: REF, ops: deletions(1) }, 's1').catch(() => {});
    return calls.includes('page.markEdit');
  };

  it('tracks the save of an edit, even one that failed part-way', async () => {
    expect(await run(true, false)).toBe(true);
    expect(await run(true, true)).toBe(true);
  });

  it('does not wait for a save when nothing changed', async () => {
    expect(await run(false, true)).toBe(false);
    expect(await run(false, false)).toBe(false);
  });
});

describe('opening while the page is still loading', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('waits for the notebook content, which arrives after the editor', async () => {
    const { c, state } = setup();
    state.accelerator = null;
    let opened: any;
    void c.handle('open', { ref: REF }, 's1').then((r) => (opened = r));
    await vi.advanceTimersByTimeAsync(5000);
    expect(opened).toBeUndefined();
    state.accelerator = 'none';
    await vi.advanceTimersByTimeAsync(1500);
    expect(opened).toMatchObject({ accelerator: 'none' });
  });

  it('opens anyway if the setting never appears', async () => {
    const { c, state } = setup();
    state.accelerator = null;
    const opened = c.handle('open', { ref: REF }, 's1');
    await vi.advanceTimersByTimeAsync(17_000);
    expect(await opened).toMatchObject({ session: 'idle', accelerator: 'unknown' });
  });
});

describe('sharing', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('gives a notebook to one agent until 2 minutes after its last request', async () => {
    const { c } = setup();
    await c.handle('read', { ref: REF }, 's1');
    await expect(c.handle('read', { ref: REF }, 's2')).rejects.toEqual(code('NOTEBOOK_BUSY'));
    vi.advanceTimersByTime(119_000);
    await c.handle('read', { ref: REF }, 's1');
    vi.advanceTimersByTime(119_000);
    await expect(c.handle('read', { ref: REF }, 's2')).rejects.toEqual(code('NOTEBOOK_BUSY'));
    vi.advanceTimersByTime(2_000);
    await c.handle('read', { ref: REF }, 's2');
  });

  it('frees a notebook as soon as its agent disconnects', async () => {
    const { c } = setup();
    await c.handle('read', { ref: REF }, 's1');
    c.release('s2');
    await expect(c.handle('read', { ref: REF }, 's2')).rejects.toEqual(code('NOTEBOOK_BUSY'));
    c.release('s1');
    await c.handle('read', { ref: REF }, 's2');
  });

  it('refuses everything once stopped', async () => {
    const { c, calls } = setup();
    c.stopped = true;
    await expect(c.handle('read', { ref: REF }, 's1')).rejects.toEqual(code('STOPPED'));
    await expect(c.handle('status', {}, 's1')).rejects.toEqual(code('STOPPED'));
    expect(calls).toEqual([]);
  });

  it('waits for a save when asked', async () => {
    const { c, saves } = setup();
    saves.pending = 1;
    const status = c.handle('status', { waitForSave: true }, 's1');
    await vi.advanceTimersByTimeAsync(3000);
    saves.pending = 0;
    await vi.advanceTimersByTimeAsync(2000);
    expect(await status).toMatchObject({ notebooks: [{ saves: { pending: 0 } }] });
  });
});
