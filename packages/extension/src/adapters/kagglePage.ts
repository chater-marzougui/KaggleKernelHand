/**
 * Runs in the page's own JavaScript world, in the outer kaggle.com page.
 * Everything that depends on that page's buttons and requests lives here.
 */
import { KkhError, type SaveState } from '@kkh/protocol';

/**
 * The page copies the notebook shortly before it uploads it. An edit made
 * less than this long before the upload may have missed the copy.
 */
const MARGIN_MS = 1000;
/** Kaggle autosaves at most every 30 s. */
const UNKNOWN_AFTER_MS = 40_000;

export function createPageAdapter(win: any) {
  let edits: number[] = [];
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
