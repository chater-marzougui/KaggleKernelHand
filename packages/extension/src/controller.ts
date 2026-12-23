import { KkhError, shorten, type Method, type Question, type SaveState } from '@kkh/protocol';
import { approvalFor } from './policy';

export interface OpenNotebook {
  tabId: number;
  ref: string;
  title: string;
}

/** Everything the controller needs from Chrome, so it can be tested without it. */
export interface Browser {
  notebooks(): Promise<OpenNotebook[]>;
  openTab(ref: string): Promise<number>;
  show(tabId: number): Promise<void>;
  call(
    tabId: number,
    target: 'page' | 'notebook',
    method: string,
    param?: unknown,
    timeoutMs?: number,
  ): Promise<any>;
  approve(request: Question): Promise<boolean>;
  allowed(): Promise<string[]>;
  allow(ref: string): Promise<void>;
}

interface NotebookState {
  ready: boolean;
  kernel: string | null;
  accelerator: string | null;
  revision: number;
}

const LOCK_MS = 120_000;
const HOUR_MS = 3_600_000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface Activity {
  /** Empty when it is not about one open notebook. */
  ref: string;
  text: string;
  ok: boolean;
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** What to record about a request, in the user's words. Null for mere looking. */
function nameOf(method: Method, p: Record<string, any>): string | null {
  switch (method) {
    case 'open':
      return 'Opened the notebook';
    case 'read':
      return 'Read the notebook';
    case 'edit':
      return `Made ${count(p.ops?.length ?? 0, 'change')}`;
    case 'run':
      return `Ran ${count(p.cells?.length ?? 0, 'cell')}`;
    case 'exec':
      return 'Ran code outside the cells';
    case 'kernel':
      return p.action === 'restart' ? 'Restarted the kernel' : 'Interrupted the code';
    case 'session':
      return p.action === 'start' ? 'Started a session' : 'Stopped the session';
    case 'environment':
      return 'Changed the machine settings';
    case 'inputs':
      return p.action === 'list' ? null : `${p.action === 'attach' ? 'Attached' : 'Detached'} data`;
    default:
      return null;
  }
}

/** The server words its own questions, so check the shape before showing one. */
function tidy(p: Record<string, any>): Question {
  const text = (v: unknown, max: number) => String(v).slice(0, max);
  const facts = Array.isArray(p.facts) ? p.facts.slice(0, 12) : [];
  return {
    title: text(p.title, 200),
    action: typeof p.action === 'string' && p.action ? text(p.action, 40) : 'Approve',
    facts: facts.map((f: any) => ({
      label: text(f?.label, 40),
      value: shorten(String(f?.value), 2000, 'not all shown'),
    })),
    ...(typeof p.warning === 'string' && { warning: text(p.warning, 600) }),
    tone: p.tone === 'danger' ? 'danger' : 'normal',
  };
}

/** What agents are told about a notebook. */
const describe = (s: NotebookState, shown: string | null) => ({
  session: s.kernel ?? 'off',
  accelerator: shown ?? s.accelerator ?? 'unknown',
});

/** Decides whether a request may run, then carries it out. */
export class Controller {
  stopped = false;
  /** Told about each thing an agent does. */
  onActivity: (a: Activity) => void = () => {};
  onBusy: (busy: boolean) => void = () => {};
  private working = 0;
  /** Handles of cells that agents added, which they may delete freely. */
  private added = new Set<string>();
  /** When agents deleted the user's cells without asking, by notebook. */
  private deleted = new Map<string, number[]>();
  private locks = new Map<string, { owner: string; active: number; last: number }>();

  constructor(private readonly browser: Browser) {}

  async handle(method: Method, params: Record<string, any>, serverId: string): Promise<unknown> {
    if (this.stopped) {
      throw new KkhError(
        'STOPPED',
        'The user has stopped agent access in the extension.',
        'Tell the user. Only they can resume it, from the extension button.',
      );
    }
    if (method === 'status') return this.status(params);
    if (method === 'approve') {
      const question = tidy(params);
      const approved = await this.browser.approve(question);
      this.onActivity({
        ref: '',
        text: `You ${approved ? 'approved' : 'declined'}: ${question.title}`,
        ok: approved,
      });
      return { approved };
    }

    const ref = params.ref;
    if (typeof ref !== 'string' || !/^[\w-]+\/[\w-]+$/.test(ref)) {
      throw new KkhError(
        'INVALID_REQUEST',
        `"${ref}" is not a notebook name.`,
        'Use the form owner/notebook-name, as in the notebook address after /code/.',
      );
    }
    const release = this.lock(ref, serverId);
    if (this.working++ === 0) this.onBusy(true);
    const name = nameOf(method, params);
    try {
      const result =
        method === 'open'
          ? await this.open(ref, params)
          : await this.act(method, params, await this.allowedTab(ref));
      if (name) this.onActivity({ ref, text: name, ok: true });
      return result;
    } catch (e) {
      const error = KkhError.from(e);
      if (error.code === 'APPROVAL_DENIED') {
        const title = error.message.replace(/^The user did not approve: /, '');
        this.onActivity({ ref, text: `You declined: ${title}`, ok: false });
      } else if (name) this.onActivity({ ref, text: `${name}, but it failed`, ok: false });
      throw e;
    } finally {
      release();
      if (--this.working === 0) this.onBusy(false);
    }
  }

  get busy(): boolean {
    return this.working > 0;
  }

  /** For the popup, which only looks. */
  async overview(
    tabId: number,
  ): Promise<{ session: string; accelerator: string; saves: SaveState }> {
    const [state, shown, saves] = await Promise.all([
      this.state(tabId),
      this.browser.call(tabId, 'page', 'shownAccelerator'),
      this.browser.call(tabId, 'page', 'saveState'),
    ]);
    return { ...describe(state, shown), saves };
  }

  /** Frees the notebooks of an agent that has disconnected. */
  release(serverId: string): void {
    for (const [ref, lock] of this.locks) if (lock.owner === serverId) this.locks.delete(ref);
  }

  private lock(ref: string, owner: string): () => void {
    const held = this.locks.get(ref);
    const busy = held && (held.active > 0 || Date.now() - held.last < LOCK_MS);
    if (busy && held.owner !== owner) {
      throw new KkhError(
        'NOTEBOOK_BUSY',
        'Another agent is using this notebook.',
        'Wait until it has been idle for 2 minutes, or work on a different notebook.',
      );
    }
    const lock = busy ? held : { owner, active: 0, last: 0 };
    lock.active++;
    this.locks.set(ref, lock);
    return () => {
      lock.active--;
      lock.last = Date.now();
    };
  }

  private async ask(method: Method, params: Record<string, any>, context = {}): Promise<boolean> {
    const request = approvalFor(method, params, context);
    if (request && !(await this.browser.approve(request))) {
      throw new KkhError(
        'APPROVAL_DENIED',
        `The user did not approve: ${request.title}`,
        'Do not ask again unless the user tells you to. Suggest another way forward.',
      );
    }
    return request !== null;
  }

  private async allowedTab(ref: string): Promise<number> {
    const allowed = (await this.browser.allowed()).includes(ref);
    const tab = allowed && (await this.browser.notebooks()).find((n) => n.ref === ref);
    if (!tab) {
      throw new KkhError(
        'NOTEBOOK_NOT_OPEN',
        `"${ref}" is not open in Chrome, or the user has not allowed agents to use it.`,
        'Call notebook_open first.',
      );
    }
    return tab.tabId;
  }

  /** The page is right about the accelerator: the notebook's own copy can be missing or old. */
  private accelerator = (tabId: number): Promise<string | null> =>
    this.browser.call(tabId, 'page', 'environment', undefined, 30_000).then(
      (e) => e.accelerator ?? null,
      () => null,
    );

  private state = (tabId: number): Promise<NotebookState> =>
    this.browser.call(tabId, 'notebook', 'state');

  private async status(params: Record<string, any>) {
    const allowed = await this.browser.allowed();
    const report = async (n: OpenNotebook) => {
      const base = { ref: n.ref, allowed: allowed.includes(n.ref) };
      if (!base.allowed) return base;
      try {
        const saves = params.waitForSave
          ? await this.waitForSave(n.tabId)
          : await this.browser.call(n.tabId, 'page', 'saveState');
        const shown = await this.browser.call(n.tabId, 'page', 'shownAccelerator');
        return { ...base, ...describe(await this.state(n.tabId), shown), saves };
      } catch (e) {
        return { ...base, problem: KkhError.from(e).message };
      }
    };
    return { notebooks: await Promise.all((await this.browser.notebooks()).map(report)) };
  }

  private async waitForSave(tabId: number): Promise<SaveState> {
    const end = Date.now() + 42_000;
    for (;;) {
      const saves: SaveState = await this.browser.call(tabId, 'page', 'saveState');
      if (saves.pending === 0 || Date.now() > end) return saves;
      await sleep(1000);
    }
  }

  private async open(ref: string, params: Record<string, any>) {
    if (!(await this.browser.allowed()).includes(ref)) {
      await this.ask('open', params);
      await this.browser.allow(ref);
    }
    const tab = (await this.browser.notebooks()).find((n) => n.ref === ref);
    const tabId = tab?.tabId ?? (await this.browser.openTab(ref));
    const end = Date.now() + 60_000;
    let readySince: number | null = null;
    for (;;) {
      const state = await this.state(tabId).catch(() => null);
      readySince = state?.ready ? (readySince ?? Date.now()) : null;
      // The editor appears before the notebook's cells and settings are loaded.
      const loaded = state?.accelerator || (readySince && Date.now() - readySince >= 15_000);
      if (state?.ready && loaded) {
        // Also starts save tracking.
        if (!(await this.browser.call(tabId, 'page', 'everShown'))) {
          await this.browser.show(tabId);
        }
        return { ref, ...describe(state, await this.accelerator(tabId)) };
      }
      if (Date.now() > end) {
        throw new KkhError(
          'USER_ACTION_NEEDED',
          'The notebook did not finish loading within a minute.',
          'Ask the user to look at the tab: they may need to sign in to Kaggle, or the notebook may not exist.',
        );
      }
      await sleep(1000);
    }
  }

  private async act(method: Method, params: Record<string, any>, tabId: number) {
    const { ref: _, ...rest } = params;
    switch (method) {
      case 'read':
        return this.browser.call(tabId, 'notebook', 'read');
      case 'edit': {
        const theirs = params.ops.filter(
          (o: { op: string; cell: string }) => o.op === 'delete' && !this.added.has(o.cell),
        ).length;
        const recent = (this.deleted.get(params.ref) ?? []).filter((t) => Date.now() - t < HOUR_MS);
        // Counted before anything else, so that two edits at once cannot both be free.
        const counted = [...recent, ...Array<number>(theirs).fill(Date.now())];
        this.deleted.set(params.ref, counted);
        const giveBack = (n: number) => {
          const list = this.deleted.get(params.ref) ?? [];
          this.deleted.set(params.ref, list.slice(0, Math.max(0, list.length - n)));
        };
        const asked = await this.ask(method, params, {
          recentDeletions: recent.length,
          countedDeletions: theirs,
        }).catch((e) => {
          giveBack(theirs);
          throw e;
        });
        if (asked) this.deleted.set(params.ref, []);
        let failed = true;
        const deletions = params.ops.filter((o: { op: string }) => o.op === 'delete').length;
        const before = (await this.state(tabId)).revision;
        try {
          const result = await this.browser.call(
            tabId,
            'notebook',
            'edit',
            params.ops,
            15_000 + deletions * 1200,
          );
          // The result lists every cell that was not deleted, in the order asked.
          params.ops
            .filter((o: { op: string }) => o.op !== 'delete')
            .forEach((o: { op: string }, i: number) => {
              const cell = result?.cells?.[i]?.cell;
              if (o.op === 'insert' && cell) this.added.add(cell);
            });
          failed = false;
          return result;
        } finally {
          // Also after a failure: part of the batch may have been applied.
          const after = await this.state(tabId).catch(() => null);
          if (failed && !asked && after) {
            // Give back the deletions that cannot have happened.
            giveBack(Math.max(0, theirs - (after.revision - before)));
          }
          if (after?.revision !== before) {
            await this.browser.call(tabId, 'page', 'markEdit').catch(() => {});
          }
        }
      }
      case 'run':
      case 'exec':
        return this.browser.call(tabId, 'notebook', method, rest, params.waitMs + 10_000);
      case 'output':
        return this.browser.call(tabId, 'notebook', 'output', rest);
      case 'kernel':
        await this.ask(method, params);
        return this.browser.call(tabId, 'notebook', 'kernel', rest, 45_000);
      case 'environment':
        if (await this.browser.call(tabId, 'page', 'sessionRunning')) {
          throw new KkhError(
            'INVALID_REQUEST',
            'The environment cannot be changed while a session is running.',
            'Stop the session first with session_control. That loses all variables.',
          );
        }
        await this.ask(method, params);
        return this.browser.call(tabId, 'page', 'setEnvironment', rest, 60_000);
      case 'inputs':
        return this.browser.call(tabId, 'page', 'inputs', rest, 60_000);
      case 'session':
        return params.action === 'start' ? this.start(params, tabId) : this.stop(tabId);
      default:
        throw new KkhError(
          'INVALID_REQUEST',
          `Unknown request "${method}".`,
          'Update the extension.',
        );
    }
  }

  private async start(params: Record<string, any>, tabId: number) {
    let state = await this.state(tabId);
    const accelerator = await this.accelerator(tabId);
    if (!(await this.browser.call(tabId, 'page', 'sessionRunning'))) {
      await this.ask('session', params, { accelerator });
      await this.browser.call(tabId, 'page', 'session', { action: 'start' });
    }
    const end = Date.now() + 150_000;
    for (;;) {
      state = await this.state(tabId).catch(() => state);
      if (state.kernel && state.kernel !== 'unknown' && state.kernel !== 'starting') {
        return describe(state, accelerator);
      }
      if (Date.now() > end) {
        throw new KkhError(
          'TIMEOUT',
          'The session is still starting after two and a half minutes.',
          'Check kkh_status in a minute, or ask the user to look at the Kaggle page.',
        );
      }
      await sleep(1000);
    }
  }

  private async stop(tabId: number) {
    await this.browser.call(tabId, 'page', 'session', { action: 'stop' });
    for (let i = 0; i < 20; i++) {
      if (!(await this.browser.call(tabId, 'page', 'sessionRunning'))) return { stopped: true };
      await sleep(500);
    }
    throw new KkhError(
      'USER_ACTION_NEEDED',
      'The session did not stop within 10 seconds.',
      'Ask the user to look at the Kaggle page.',
    );
  }
}
