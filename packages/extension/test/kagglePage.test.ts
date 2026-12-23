import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPageAdapter } from '../src/adapters/kagglePage';

const API = 'https://www.kaggle.com/api/i/kernels.KernelsService/';

function setup(html = '') {
  const win = new JSDOM(`<body>${html}</body>`).window as any;
  let respond: (ok: boolean) => void = () => {};
  const original = vi.fn(
    () => new Promise((r) => (respond = (ok) => r({ ok, status: ok ? 200 : 500, body: 'body' }))),
  );
  win.fetch = original;
  const page = createPageAdapter(win);
  /** One autosave as Kaggle does it: upload the content, then update the draft. */
  const autosave = async (ok = true) => {
    const upload = win.fetch('https://www.kaggle.com/api/i/blobs.BlobsService/StartBlobUpload');
    respond(true);
    await upload;
    vi.advanceTimersByTime(700);
    const draft = win.fetch(`${API}UpdateKernelDraft`);
    respond(ok);
    return draft;
  };
  return { win, page, autosave, original };
}

describe('knowing when an edit is saved', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('counts an edit as saved after a later autosave', async () => {
    const { page, autosave } = setup();
    page.markEdit();
    expect(page.saveState()).toEqual({ pending: 1, unknown: 0, lastSavedAt: null });
    vi.advanceTimersByTime(5000);
    const at = Date.now() + 700;
    await autosave();
    expect(page.saveState()).toEqual({ pending: 0, unknown: 0, lastSavedAt: at });
  });

  it('does not count an autosave whose upload began before, or just after, the edit', async () => {
    const { win, page, autosave } = setup();
    void win.fetch('https://www.kaggle.com/api/i/blobs.BlobsService/StartBlobUpload');
    vi.advanceTimersByTime(100);
    page.markEdit();
    vi.advanceTimersByTime(600);
    const draft = win.fetch(`${API}UpdateKernelDraft`);
    await autosave(); // answers, and begins 600 ms after the edit
    void draft;
    expect(page.saveState().pending).toBe(1);
    vi.advanceTimersByTime(30_000);
    await autosave();
    expect(page.saveState().pending).toBe(0);
  });

  it('does not count a failed save', async () => {
    const { page, autosave } = setup();
    page.markEdit();
    vi.advanceTimersByTime(5000);
    await autosave(false);
    expect(page.saveState().pending).toBe(1);
  });

  it('says "unknown" after 40 seconds, until a later save covers the edit', async () => {
    const { page, autosave } = setup();
    page.markEdit();
    vi.advanceTimersByTime(40_001);
    expect(page.saveState()).toMatchObject({ pending: 0, unknown: 1 });
    await autosave();
    expect(page.saveState()).toMatchObject({ pending: 0, unknown: 0 });
  });

  it("leaves the page's own requests alone", async () => {
    const { win, autosave, original } = setup();
    expect(await autosave()).toMatchObject({ ok: true, body: 'body' });
    void win.fetch('/other', { method: 'POST' });
    expect(original).toHaveBeenLastCalledWith('/other', { method: 'POST' });
  });
});

it('knows whether the tab was ever shown', () => {
  const { win, page } = setup();
  let entries: { name: string }[] = [];
  Object.defineProperty(win.document, 'visibilityState', { value: 'hidden', configurable: true });
  win.performance.getEntriesByType = (type: string) => (type === 'visibility-state' ? entries : []);
  entries = [{ name: 'hidden' }];
  expect(page.everShown()).toBe(false);
  entries = [{ name: 'hidden' }, { name: 'visible' }, { name: 'hidden' }];
  expect(page.everShown()).toBe(true);
});

describe('the session', () => {
  it('starts and stops with the page buttons', () => {
    const { win, page } = setup('<button aria-label="Start session"></button>');
    const button = win.document.querySelector('button');
    const click = vi.fn();
    button.addEventListener('click', click);
    expect(page.sessionRunning()).toBe(false);
    page.session({ action: 'start' });
    expect(click).toHaveBeenCalledTimes(1);
    button.setAttribute('aria-label', 'Stop session');
    expect(page.sessionRunning()).toBe(true);
    page.session({ action: 'start' }); // already running: nothing to press
    expect(click).toHaveBeenCalledTimes(1);
    page.session({ action: 'stop' });
    expect(click).toHaveBeenCalledTimes(2);
  });

  it('says when the buttons are missing', () => {
    const { page } = setup();
    expect(page.probe()).toBe(false);
    expect(() => page.session({ action: 'start' })).toThrow(
      expect.objectContaining({ code: 'KAGGLE_UI_CHANGED' }),
    );
  });
});
