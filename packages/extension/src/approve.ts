import type { Question } from '@kkh/protocol';

const $ = <T extends HTMLElement>(s: string) => document.querySelector(s) as T;
const id = location.hash.slice(1);
const approve = $<HTMLButtonElement>('#approve');
const decline = $<HTMLButtonElement>('#decline');

const answer = (approved: boolean) => {
  approve.disabled = decline.disabled = true;
  chrome.runtime.sendMessage({ kind: 'answer', id, approved }).catch(expired);
};

/** Chrome may have restarted the extension, which forgets open questions. */
function expired(): void {
  $('#title').textContent = 'This question has expired';
  $('#facts').replaceChildren();
  $('#warning').hidden = false;
  $('#warning').textContent = 'Nothing was done. The agent can ask again.';
  approve.hidden = true;
  decline.disabled = false;
  decline.textContent = 'Close';
  decline.onclick = () => window.close();
  $('#time').textContent = '';
}

/** Makes the window as tall as its content, within the screen. */
async function fit(): Promise<void> {
  const frame = window.outerHeight - window.innerHeight;
  const height = Math.min(document.body.scrollHeight + frame, screen.availHeight - 80, 720);
  const { id: windowId } = await chrome.windows.getCurrent();
  if (windowId !== undefined) await chrome.windows.update(windowId, { height: Math.round(height) });
}

async function show(): Promise<void> {
  const open: { question: Question; until: number } | null = await chrome.runtime
    .sendMessage({ kind: 'approval', id })
    .catch(() => null);
  if (!open) return expired();
  const { question, until } = open;
  document.title = question.title;
  $('#title').textContent = question.title;
  for (const { label, value } of question.facts) {
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = label;
    dd.textContent = value;
    // Long values scroll, so the keyboard must be able to reach them.
    if (value.length > 300) dd.tabIndex = 0;
    $('#facts').append(dt, dd);
  }
  $('#warning').hidden = !question.warning;
  $('#warning').textContent = question.warning ?? '';
  approve.textContent = question.action;
  if (question.tone === 'danger') approve.classList.replace('main', 'danger');
  approve.onclick = () => answer(true);
  decline.onclick = () => answer(false);
  document.addEventListener('keydown', (e) => e.key === 'Escape' && answer(false));
  // The window can appear while the user is typing or clicking elsewhere.
  setTimeout(() => (approve.disabled = false), 1000);
  decline.focus();

  const tick = () => {
    const left = Math.max(0, Math.round((until - Date.now()) / 1000));
    const time = left >= 60 ? `${Math.ceil(left / 60)} minutes` : `${left} seconds`;
    $('#time').textContent = `No answer in ${time} counts as no.`;
  };
  tick();
  setInterval(tick, 1000);
  await document.fonts.ready;
  await fit();
}
void show();
