import { KkhError } from '@kkh/protocol';
import { askUser } from './approvals';
import type { Browser, OpenNotebook } from './controller';

const EDITOR = /^https:\/\/www\.kaggle\.com\/code\/([\w-]+\/[\w-]+)\/edit(?:[/?#]|$)/;
const JUPYTER_HOST = 'kkb-production.jupyter-proxy.kaggle.net';
type Target = 'page' | 'notebook';

const notReady = () =>
  new KkhError(
    'KAGGLE_UI_CHANGED',
    'The notebook editor was not found on the page. It may still be loading.',
    'Wait a few seconds and try once more. If it still fails, tell the user the live tools need an update.',
  );

export async function allowedNotebooks(): Promise<string[]> {
  const { allowed } = await chrome.storage.local.get('allowed');
  return Array.isArray(allowed) ? allowed : [];
}

export async function setAllowed(ref: string, on: boolean): Promise<void> {
  const others = (await allowedNotebooks()).filter((r) => r !== ref);
  await chrome.storage.local.set({ allowed: on ? [...others, ref] : others });
}

export async function openNotebooks(): Promise<OpenNotebook[]> {
  const tabs = await chrome.tabs.query({ url: 'https://www.kaggle.com/code/*' });
  return tabs.flatMap((t) => {
    const ref = EDITOR.exec(t.url ?? '')?.[1];
    return ref && t.id !== undefined
      ? [{ tabId: t.id, ref, title: (t.title ?? ref).replace(/ \| Kaggle$/, '') }]
      : [];
  });
}

async function frameOf(tabId: number, target: Target): Promise<number> {
  if (target === 'page') return 0;
  const frames = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: () => location.hostname,
  });
  const frame = frames.find((f) => f.result === JUPYTER_HOST);
  if (!frame) throw notReady();
  return frame.frameId;
}

/** Calls one adapter method inside the page and brings back its result or error. */
async function invoke(tabId: number, target: Target, method: string, param: unknown) {
  const where = { tabId, frameIds: [await frameOf(tabId, target)] };
  await chrome.scripting.executeScript({
    target: where,
    world: 'MAIN',
    files: [`inject/${target}.js`],
  });
  const [frame] = await chrome.scripting.executeScript({
    target: where,
    world: 'MAIN',
    args: [`kkh.${target}`, method, param ?? null],
    func: async (key: string, name: string, arg: any) => {
      try {
        const adapter = (window as any)[Symbol.for(key)];
        return { value: (await adapter[name](arg)) ?? null };
      } catch (e: any) {
        return {
          error: { code: e?.code ?? 'INTERNAL', message: String(e?.message ?? e), next: e?.next },
        };
      }
    },
  });
  const outcome = frame?.result as { value?: unknown; error?: unknown } | null | undefined;
  if (!outcome) throw notReady();
  if (outcome.error) throw KkhError.from(outcome.error);
  return outcome.value;
}

export const chromeBrowser: Browser = {
  notebooks: openNotebooks,
  allowed: allowedNotebooks,
  allow: (ref) => setAllowed(ref, true),
  approve: askUser,

  async openTab(ref) {
    const tab = await chrome.tabs.create({
      url: `https://www.kaggle.com/code/${ref}/edit`,
      active: false,
    });
    return tab.id!;
  },

  async show(tabId) {
    await chrome.tabs.update(tabId, { active: true });
  },

  call(tabId, target, method, param, timeoutMs = 10_000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(
            new KkhError(
              'USER_ACTION_NEEDED',
              'The Kaggle page did not respond. It may be showing a message box.',
              'Ask the user to look at the notebook tab and answer any box, then read the notebook again.',
            ),
          ),
        timeoutMs,
      );
      invoke(tabId, target, method, param)
        .catch((e) => {
          // Chrome's own words for a tab or frame that went away mid-request.
          if (
            /no tab with id|frame with id|frame was removed|no frame|cannot access/i.test(
              e?.message,
            )
          ) {
            throw new KkhError(
              'NOTEBOOK_NOT_OPEN',
              'The notebook tab was closed, reloaded or left, so the result is unknown.',
              'Call notebook_open, then notebook_read to see the current state.',
            );
          }
          throw e;
        })
        .then(resolve, reject)
        .finally(() => clearTimeout(timer));
    });
  },
};
