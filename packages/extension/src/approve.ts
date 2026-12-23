const id = location.hash.slice(1);
const $ = (s: string) => document.querySelector(s) as HTMLElement;
const answer = (approved: boolean) => chrome.runtime.sendMessage({ kind: 'answer', id, approved });

void chrome.runtime.sendMessage({ kind: 'approval', id }).then((request) => {
  if (!request) return window.close();
  $('h1').textContent = request.title;
  for (const line of request.details) {
    const p = document.createElement('p');
    p.textContent = line;
    $('#details').append(p);
  }
});

const approve = $('#approve') as HTMLButtonElement;
// The window can appear while the user is typing or clicking elsewhere.
setTimeout(() => (approve.disabled = false), 1000);
approve.addEventListener('click', () => void answer(true));
$('#decline').addEventListener('click', () => void answer(false));
