/**
 * Runs in the page's own JavaScript world, in the outer kaggle.com page.
 * Everything that depends on that page's buttons and requests lives here.
 */
import { KkhError, type Accelerator, type InputsRequest, type SaveState } from '@kkh/protocol';

/**
 * The page copies the notebook shortly before it uploads it. An edit made
 * less than this long before the upload may have missed the copy.
 */
const MARGIN_MS = 1000;
/** Kaggle autosaves at most every 30 s. */
const UNKNOWN_AFTER_MS = 40_000;

const ACCELERATOR_NAMES: Record<Accelerator, string> = {
  none: 'None',
  gpu_t4x2: 'GPU T4 x2',
  tpu_v5e8: 'TPU v5e-8',
};
const ATTACHED = /^More actions for \((.*)\)$/;

const changed = (what: string) =>
  new KkhError(
    'KAGGLE_UI_CHANGED',
    `${what} could not be found or did not respond on the Kaggle page.`,
    'Ask the user to make this change on the Kaggle page, and tell them the live tools may need an update.',
  );
const invalid = (message: string, next: string) => new KkhError('INVALID_REQUEST', message, next);

interface Options {
  patienceMs?: number;
  /** The adapter this one replaces after an update of the extension. */
  previous?: { saveState(): SaveState };
}

export function createPageAdapter(win: any, { patienceMs = 10_000, previous }: Options = {}) {
  const before = previous?.saveState();
  // Unsaved edits must not be forgotten. Their times are, so start them over.
  let edits: number[] = Array(before ? before.pending + before.unknown : 0).fill(Date.now());
  let lastSavedAt: number | null = null;
  let uploadStarted: number | null = null;

  const original = win.fetch;
  win.fetch = function (this: unknown, ...args: any[]) {
    const url = String(args[0]?.url ?? args[0]);
    const result = original.apply(this, args);
    if (url.includes('StartBlobUpload')) {
      uploadStarted = Date.now();
    } else if (url.includes('UpdateKernelDraft')) {
      const copiedBy = uploadStarted ?? Date.now();
      uploadStarted = null;
      result.then(
        (r: Response) => {
          if (!r.ok) return;
          lastSavedAt = Date.now();
          edits = edits.filter((at) => at + MARGIN_MS > copiedBy);
        },
        () => {},
      );
    }
    return result;
  };

  const button = (label: string): HTMLElement | null =>
    win.document.querySelector(`button[aria-label="${label}"]`);
  const sessionRunning = () => button('Stop session') !== null;

  const all = (selector: string): HTMLElement[] => [...win.document.querySelectorAll(selector)];
  const textOf = (e: Element) => (e.textContent ?? '').replace(/\s+/g, ' ').trim();
  const labelOf = (e: Element) => e.getAttribute('aria-label') ?? '';

  /** Waits for something to appear, for as long as is reasonable. */
  async function until<T>(find: () => T | null | undefined | false): Promise<T | null> {
    const end = Date.now() + patienceMs;
    for (;;) {
      const found = find();
      if (found) return found;
      if (Date.now() > end) return null;
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  const combo = () =>
    all('[role=combobox]').find((e) => labelOf(e).startsWith('Select Accelerator'));
  const internetBox = () =>
    all('input[type=checkbox]').find((e) =>
      /Internet (on|off)/i.test(textOf(e.closest('label') ?? e.parentElement!)),
    ) as HTMLInputElement | undefined;
  const accelerator = () => /Accelerator\. (.*) currently selected/.exec(labelOf(combo()!))?.[1];

  async function openOptions() {
    if (!combo()) button('Expand Session options')?.click();
    if (!(await until(() => combo() && internetBox()))) throw changed('The session options');
  }
  const readEnvironment = () => {
    const name = accelerator();
    return {
      accelerator: name === 'No accelerator' || !name ? 'None' : name,
      internet: internetBox()!.checked,
    };
  };

  async function chooseAccelerator(choice: Accelerator) {
    const name = ACCELERATOR_NAMES[choice];
    if (readEnvironment().accelerator === name) return;
    combo()!.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true, button: 0 }));
    const option = await until(() => all('[role=option]').find((e) => textOf(e) === name));
    if (!option) throw changed(`The accelerator "${name}"`);
    option.click();
    if (choice !== 'none') {
      // Kaggle asks once more. The user has already approved exactly this.
      const confirm = await until(() =>
        all('[role=dialog] button').find((e) => textOf(e) === `Turn on ${name}`),
      );
      if (!confirm) throw changed('The accelerator confirmation');
      confirm.click();
    }
    if (!(await until(() => readEnvironment().accelerator === name))) {
      throw changed('The accelerator setting');
    }
  }

  const attached = () => all('button').flatMap((e) => ATTACHED.exec(labelOf(e))?.[1] ?? []);

  const searchBox = () =>
    win.document.querySelector('input[placeholder="Search keyword or URL"]') as HTMLInputElement;
  const addInput = () => all('button').find((e) => /Add Input$/.test(textOf(e)));

  /** The Add Input panel hides the list of attached data, so close it first. */
  async function showList() {
    let panel: Element | null | undefined = searchBox();
    while (panel && !/^\W*Add Input/.test(textOf(panel))) panel = panel.parentElement;
    // Its first Close button. Escape would hide the whole sidebar.
    (panel?.querySelector('button[aria-label="Close"]') as HTMLElement | null)?.click();
    if (!(await until(() => !searchBox() && addInput()))) throw changed('The list of inputs');
  }

  async function attach(url: string, label: string) {
    const had = attached();
    addInput()!.click();
    const input = await until(searchBox);
    if (!input) throw changed('The Add Input panel');

    const adders = () =>
      all('button').filter((e) =>
        /^Add (Dataset|Competition|Notebook Output|Model) /.test(labelOf(e)),
      );
    const before = new Set(adders());
    // React only notices a value set through the original property.
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')!.set!.call(input, url);
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
    input.dispatchEvent(
      new win.KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }),
    );
    // Results from an earlier search stay for a moment: wait for new ones.
    const isAdd = (e: Element) => labelOf(e).startsWith(`Add ${label} `);
    const match = await until(() => {
      const now = adders().filter((e) => !before.has(e));
      return now.length === 1 && adders().length === 1 && isAdd(now[0]!) ? now[0] : null;
    });
    if (!match) {
      throw invalid(`Kaggle found no single match for ${url}.`, 'Check the name.');
    }
    const title = labelOf(match).slice(`Add ${label} `.length);
    if (had.includes(title)) return { added: title, already: true };
    match.click();
    await new Promise((r) => setTimeout(r, Math.min(1000, patienceMs / 10)));
    await showList();
    const added = await until(() => attached().find((t) => !had.includes(t)));
    if (!added) {
      throw new KkhError(
        'USER_ACTION_NEEDED',
        'Kaggle did not attach it. It may be asking for something, such as accepting competition rules.',
        'Ask the user to look at the notebook tab.',
      );
    }
    return { added };
  }

  async function detach(title: string) {
    const actions = button(`More actions for (${title})`);
    if (!actions) {
      throw invalid(`"${title}" is not attached.`, 'Use notebook_inputs with action "list".');
    }
    actions.click();
    const remove = await until(() =>
      all('[role=menuitem], [role=menu] li').find((e) => /Remove$/.test(textOf(e))),
    );
    if (!remove) throw changed('The Remove command');
    remove.click();
    if (!(await until(() => !attached().includes(title)))) throw changed('The list of inputs');
  }

  return {
    probe: () => sessionRunning() || button('Start session') !== null,
    sessionRunning,

    session({ action }: { action: 'start' | 'stop' }) {
      if ((action === 'start') === sessionRunning()) return { pressed: false };
      const target = button(action === 'start' ? 'Start session' : 'Stop session');
      if (!target) {
        throw new KkhError(
          'KAGGLE_UI_CHANGED',
          `The ${action} session button was not found on the Kaggle page.`,
          `Ask the user to ${action} the session from the Kaggle page.`,
        );
      }
      target.click();
      return { pressed: true };
    },

    /** Kaggle does not autosave in a tab that has never been visible. */
    everShown: (): boolean =>
      win.document.visibilityState === 'visible' ||
      win.performance
        .getEntriesByType('visibility-state')
        .some((e: { name: string }) => e.name === 'visible'),

    /** Read without touching the page: null while the options are folded away. */
    shownAccelerator: () => (combo() ? readEnvironment().accelerator : null),

    async environment() {
      await openOptions();
      return readEnvironment();
    },

    async setEnvironment(change: { accelerator?: Accelerator; internet?: boolean }) {
      await openOptions();
      if (change.accelerator) await chooseAccelerator(change.accelerator);
      if (change.internet !== undefined && internetBox()!.checked !== change.internet) {
        internetBox()!.click();
        if (!(await until(() => internetBox()?.checked === change.internet))) {
          throw changed('The internet setting');
        }
      }
      return readEnvironment();
    },

    async inputs(request: InputsRequest) {
      await showList();
      try {
        const result = request.action === 'attach' ? await attach(request.url, request.label) : {};
        if (request.action === 'detach') await detach(request.title);
        await showList();
        return { attached: attached(), ...result };
      } finally {
        if (searchBox()) await showList().catch(() => {});
      }
    },

    markEdit() {
      edits.push(Date.now());
    },

    saveState(): SaveState {
      const unknown = edits.filter((at) => Date.now() - at > UNKNOWN_AFTER_MS).length;
      return { pending: edits.length - unknown, unknown, lastSavedAt };
    },
  };
}

export type PageAdapter = ReturnType<typeof createPageAdapter>;
