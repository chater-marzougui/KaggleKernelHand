const $ = <T extends HTMLElement>(s: string) => document.querySelector(s) as T;
const send = (m: object) => chrome.runtime.sendMessage(m);

async function show(): Promise<void> {
  const o = await send({ kind: 'overview' });
  if (!o) return;
  $('#status').textContent = !o.paired
    ? 'Not paired yet'
    : o.stopped
      ? 'Stopped: agents have no access'
      : o.agents
        ? `Connected to ${o.agents} agent${o.agents === 1 ? '' : 's'}`
        : 'Paired, waiting for an agent';
  $<HTMLDetailsElement>('#pairing').open = !o.paired;
  const stop = $<HTMLButtonElement>('#stop');
  stop.hidden = !o.paired;
  stop.textContent = o.stopped ? 'Resume' : 'Stop all agents';
  stop.onclick = () => void send({ kind: 'stop', on: !o.stopped }).then(show);

  $('#notebooks').replaceChildren(
    ...o.notebooks.map((n: { ref: string; title: string; allowed: boolean }) => {
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = n.allowed;
      box.onchange = () => void send({ kind: 'allow', ref: n.ref, on: box.checked });
      label.append(box, ` ${n.title}`);
      return label;
    }),
  );
  $('#none').hidden = o.notebooks.length > 0;
}

$<HTMLFormElement>('#pair').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $<HTMLInputElement>('#key');
  const secret = input.value.trim();
  if (!secret) return;
  input.value = '';
  void send({ kind: 'pair', secret }).then(show);
});
void show();
