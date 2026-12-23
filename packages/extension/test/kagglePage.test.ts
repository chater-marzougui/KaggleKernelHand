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
  const page = createPageAdapter(win, { patienceMs: 200 });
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

  it('still counts edits as unsaved when its code is replaced', async () => {
    const { win, page, autosave } = setup();
    page.markEdit();
    const next = createPageAdapter(win, { previous: page });
    expect(next.saveState().pending).toBe(1);
    vi.advanceTimersByTime(5000);
    await autosave();
    expect(next.saveState().pending).toBe(0);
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

/** Imitates Kaggle's side panel: menus appear late, and a GPU needs a second click. */
function panel({ confirmWorks = true, results = ['Add Dataset Iris Species'] } = {}) {
  const { win, page } = setup(`
    <button aria-label="Start session"></button>
    <button aria-label="Expand Session options"></button>
    <div id="options"></div>
    <button id="add">Add Input</button><button aria-label="Add cell options"></button>
    <div id="inputs"></div><div id="results"></div><div id="layer"></div>`);
  const doc = win.document;
  const $ = (s: string) => doc.querySelector(s);
  const later = (f: () => void) => setTimeout(f, 5);
  const pressed: string[] = [];
  const addButton = (parent: any, text: string, onClick: () => void, label = '') => {
    const b = doc.createElement('button');
    b.textContent = text;
    if (label) b.setAttribute('aria-label', label);
    b.addEventListener('click', () => {
      pressed.push(label || text);
      onClick();
    });
    parent.append(b);
  };

  $('[aria-label="Expand Session options"]').addEventListener('click', () =>
    later(() => {
      $('#options').innerHTML = `
        <div role="combobox" aria-label="Select Accelerator. None currently selected."></div>
        <label><input type="checkbox" checked>Internet on</label>`;
      const combo = $('[role=combobox]');
      const set = (name: string) =>
        combo.setAttribute('aria-label', `Select Accelerator. ${name} currently selected.`);
      combo.addEventListener('mousedown', () =>
        later(() => {
          $('#layer').innerHTML = ['None', 'GPU T4 x2', 'TPU v5e-8']
            .map((o) => `<li role="option">${o}</li>`)
            .join('');
          for (const o of doc.querySelectorAll('[role=option]')) {
            o.addEventListener('click', () => {
              const name = o.textContent;
              $('#layer').innerHTML = '';
              if (name === 'None') return set(name);
              $('#layer').innerHTML = '<div role="dialog"></div>';
              addButton($('[role=dialog]'), 'Cancel', () => {});
              addButton($('[role=dialog]'), `Turn on ${name}`, () => {
                $('#layer').innerHTML = '';
                if (confirmWorks) set(name);
              });
            });
          }
        }),
      );
      const box = $('input[type=checkbox]');
      box.addEventListener('click', () => {
        box.nextSibling.textContent = box.checked ? 'Internet on' : 'Internet off';
      });
    }),
  );

  const inputs = $('#inputs');
  const attach = (title: string) => {
    const row = doc.createElement('div');
    inputs.append(row);
    addButton(
      row,
      '',
      () =>
        later(() => {
          $('#layer').innerHTML = '<ul role="menu"><li role="menuitem">open Remove</li></ul>';
          $('#layer li').innerHTML = '<span>delete</span><span>Remove</span>';
          $('#layer li').addEventListener('click', () => row.remove());
        }),
      `More actions for (${title})`,
    );
  };
  // The panel takes the place of the list of attached data, as on Kaggle.
  $('#add').addEventListener('click', () =>
    later(() => {
      const hidden = [$('#inputs'), $('#add')];
      hidden.forEach((e) => e.remove());
      $('#results').innerHTML =
        '<b>Add Input</b><button aria-label="Close" id="close"></button>' +
        '<p><input placeholder="Search keyword or URL"><button aria-label="Close"></button></p><div></div>';
      $('#close').addEventListener('click', () =>
        later(() => {
          $('#results').innerHTML = '';
          doc.body.append(...hidden);
        }),
      );
      const list = $('#results div');
      for (const old of ['Add Dataset Popular one', 'Add Dataset Other']) {
        addButton(list, '+', () => attach('WRONG'), old);
      }
      $('#results input').addEventListener('keydown', (e: any) => {
        if (e.key !== 'Enter') return;
        pressed.push($('#results input').value);
        later(() => {
          list.innerHTML = '';
          for (const label of results) {
            addButton(list, '+', () => later(() => attach('Iris Species')), label);
          }
        });
      });
    }),
  );
  return { page, pressed };
}

describe('the environment', () => {
  it('reads and changes the accelerator and internet', async () => {
    const { page, pressed } = panel();
    expect(await page.environment()).toEqual({ accelerator: 'None', internet: true });
    expect(page.shownAccelerator()).toBe('None');
    expect(await page.setEnvironment({ accelerator: 'gpu_t4x2', internet: false })).toEqual({
      accelerator: 'GPU T4 x2',
      internet: false,
    });
    expect(pressed).toEqual(['Turn on GPU T4 x2']);
    expect(await page.setEnvironment({ accelerator: 'none' })).toEqual({
      accelerator: 'None',
      internet: false,
    });
  });

  it('does not claim a change that did not happen', async () => {
    const { page } = panel({ confirmWorks: false });
    await expect(page.setEnvironment({ accelerator: 'gpu_t4x2' })).rejects.toMatchObject({
      code: 'KAGGLE_UI_CHANGED',
    });
  });
});

describe('attached data', () => {
  const iris = { url: 'https://www.kaggle.com/datasets/uciml/iris', label: 'Dataset' };

  it('attaches the one exact match, lists it and removes it', async () => {
    const { page, pressed } = panel();
    expect(await page.inputs({ action: 'attach', ...iris })).toEqual({
      attached: ['Iris Species'],
      added: 'Iris Species',
    });
    expect(pressed).toEqual([iris.url, 'Add Dataset Iris Species']);
    expect(await page.inputs({ action: 'list' })).toEqual({ attached: ['Iris Species'] });
    expect(await page.inputs({ action: 'detach', title: 'Iris Species' })).toEqual({
      attached: [],
    });
  });

  it.each([[[]], [['Add Dataset A', 'Add Dataset B']], [['Add Notebook Output Iris']]])(
    'attaches nothing when the results are %j',
    async (results) => {
      const { page } = panel({ results });
      await expect(page.inputs({ action: 'attach', ...iris })).rejects.toMatchObject({
        code: 'INVALID_REQUEST',
      });
      expect(await page.inputs({ action: 'list' })).toEqual({ attached: [] });
    },
  );

  it('does not attach the same thing twice', async () => {
    const { page, pressed } = panel();
    await page.inputs({ action: 'attach', ...iris });
    pressed.length = 0;
    expect(await page.inputs({ action: 'attach', ...iris })).toEqual({
      attached: ['Iris Species'],
      added: 'Iris Species',
      already: true,
    });
    expect(pressed).toEqual([iris.url]);
  });

  it('does not call the list empty when it cannot be seen', async () => {
    const { page } = setup('<button aria-label="Start session"></button>');
    await expect(page.inputs({ action: 'list' })).rejects.toMatchObject({
      code: 'KAGGLE_UI_CHANGED',
    });
  });

  it('refuses to detach what is not attached', async () => {
    const { page } = panel();
    await expect(page.inputs({ action: 'detach', title: 'x' })).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
  });
});
