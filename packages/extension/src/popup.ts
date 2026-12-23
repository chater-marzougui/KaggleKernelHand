import type { SaveState } from '@kkh/protocol';
import type { Activity } from './controller';

export interface Overview {
  paired: boolean;
  stopped: boolean;
  wrongKey: boolean;
  busy: boolean;
  agents: number;
  notebooks: { ref: string; tabId: number; allowed: boolean }[];
  activity: (Activity & { at: number })[];
}
interface Details {
  session: string;
  accelerator: string;
  saves: SaveState;
}

const $ = <T extends HTMLElement>(s: string) => document.querySelector(s) as T;
const send = (m: object): Promise<any> => chrome.runtime.sendMessage(m);
let changingKey = false;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text) e.textContent = text;
  return e;
}
const nameOf = (ref: string) => ref.split('/')[1] ?? ref;

function headline(o: Overview): [string, string] {
  if (!o.paired) return ['Connect your agent', 'Two steps, once.'];
  if (o.stopped) return ['Agents are stopped', 'They cannot see or do anything here.'];
  if (o.wrongKey)
    return ['The key does not match', 'Run the pair command again and change the key.'];
  if (o.busy) return ['An agent is working', 'You can keep using Chrome.'];
  if (o.agents === 0) return ['Waiting for an agent', 'It connects within 30 seconds of starting.'];
  return [
    o.agents === 1 ? 'Agent connected' : `${o.agents} agents connected`,
    'Risky actions always ask you first.',
  ];
}

function describe(d: Details): string {
  const machine = /^(none|unknown)$/i.test(d.accelerator) ? '' : ` on ${d.accelerator}`;
  const session =
    d.session === 'off'
      ? `Session off`
      : `${d.session === 'busy' ? 'Running code' : 'Session on'}${machine}`;
  if (d.saves.unknown > 0) return `${session}, some edits not saved. Click the notebook's tab.`;
  return d.saves.pending > 0 ? `${session}, saving` : session;
}

function notebookRow(n: Overview['notebooks'][number]): HTMLElement {
  const row = element('li', 'notebook');
  const text = element('div');
  const name = element('button', 'name', nameOf(n.ref));
  name.type = 'button';
  name.title = `Go to ${n.ref}`;
  name.onclick = () => void send({ kind: 'show', tabId: n.tabId }).then(() => window.close());
  const state = element('p', 'quiet', n.allowed ? 'Checking' : 'Agents have no access');
  text.append(name, state);

  const toggle = element('span', 'switch');
  const box = element('input');
  box.type = 'checkbox';
  box.setAttribute('role', 'switch');
  box.setAttribute('aria-label', `Agents may use ${nameOf(n.ref)}`);
  box.checked = n.allowed;
  box.onchange = () => void send({ kind: 'allow', ref: n.ref, on: box.checked }).then(refresh);
  toggle.append(box, element('span'));
  row.append(text, toggle);

  if (n.allowed) {
    void send({ kind: 'details', tabId: n.tabId }).then(
      (d: Details | null) => {
        state.textContent = d ? describe(d) : 'Still loading, or not signed in to Kaggle';
        state.classList.toggle('problem', Boolean(d && d.saves.unknown > 0));
      },
      () => {},
    );
  }
  return row;
}

function ago(at: number): string {
  const minutes = Math.floor((Date.now() - at) / 60_000);
  if (minutes < 1) return 'now';
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h`;
}

let shownNotebooks = '';
async function refresh(): Promise<void> {
  const o: Overview | null = await send({ kind: 'overview' }).catch(() => null);
  if (!o) {
    $('#state').textContent = 'Something went wrong';
    $('#hint').textContent = 'Close this and open it again.';
    return;
  }
  const [state, hint] = headline(o);
  $('#state').textContent = state;
  $('#hint').textContent = hint;
  document.body.classList.toggle('stopped', o.stopped);
  document.body.classList.toggle('busy', o.busy && !o.stopped);

  const pairing = !o.paired || changingKey;
  $('#pairing').hidden = !pairing;
  $('#main').hidden = pairing;
  $('#cancel').hidden = !o.paired;

  const stop = $<HTMLButtonElement>('#stop');
  stop.textContent = o.stopped ? 'Let agents work again' : 'Stop all agents';
  stop.className = `button${o.stopped ? ' main' : ''}`;
  stop.onclick = () => void send({ kind: 'stop', on: !o.stopped }).then(refresh);

  // Rebuilding only on a change keeps the keyboard focus where it is.
  const key = JSON.stringify([o.notebooks, o.busy, o.activity[0]?.at]);
  if (key !== shownNotebooks) {
    shownNotebooks = key;
    $('#notebooks').replaceChildren(...o.notebooks.map(notebookRow));
  }
  $('#none').hidden = o.notebooks.length > 0;

  $('#recent').hidden = o.activity.length === 0;
  $('#activity').replaceChildren(
    ...o.activity.map((a) => {
      const row = element('li');
      const what = a.ref ? `${a.text} in ${nameOf(a.ref)}` : a.text;
      row.append(
        element('span', `what${a.ok || a.text.startsWith('You declined') ? '' : ' problem'}`, what),
        element('time', '', ago(a.at)),
      );
      return row;
    }),
  );
}

$('#copy').onclick = async () => {
  await navigator.clipboard.writeText($('#command').textContent!);
  $('#copy').textContent = 'Copied';
  setTimeout(() => ($('#copy').textContent = 'Copy'), 1500);
};
$('#change').onclick = () => {
  changingKey = true;
  void refresh().then(() => $('#key').focus());
};
$('#cancel').onclick = () => {
  changingKey = false;
  void refresh();
};
$<HTMLFormElement>('#pair').onsubmit = (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>('#key');
  const secret = input.value.trim();
  // The key is 32 letters, digits, dashes and underscores.
  if (!/^[\w-]{32}$/.test(secret)) {
    $('#key-problem').textContent = secret
      ? 'That is not a complete key. Copy the whole line, 32 characters.'
      : 'Paste the key first.';
    return;
  }
  $('#key-problem').textContent = '';
  input.value = '';
  changingKey = false;
  void send({ kind: 'pair', secret }).then(refresh);
};

chrome.storage.session.onChanged.addListener(() => void refresh());
setInterval(() => void refresh(), 5000);
void refresh();
