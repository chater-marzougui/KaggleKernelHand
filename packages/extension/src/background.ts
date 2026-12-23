import { PORTS } from '@kkh/protocol';
import { answerApproval, getApproval, listenForClosedWindows } from './approvals';
import { allowedNotebooks, chromeBrowser, openNotebooks, setAllowed } from './chromeBrowser';
import { Controller } from './controller';
import { ServerLink, isListening } from './serverLink';

const controller = new Controller(chromeBrowser);
const links = new Map<number, ServerLink>();

const settings = async () =>
  (await chrome.storage.local.get(['secret', 'stopped'])) as { secret?: string; stopped?: boolean };

async function showBadge(): Promise<void> {
  const { stopped } = await settings();
  const connected = [...links.values()].some((l) => l.connected);
  await chrome.action.setBadgeText({ text: stopped ? 'OFF' : connected ? 'ON' : '' });
  await chrome.action.setBadgeBackgroundColor({ color: stopped ? '#b3261e' : '#1a7f37' });
}

/** Looks for servers on every port that has no live link. */
async function connect(): Promise<void> {
  const { secret, stopped } = await settings();
  controller.stopped = Boolean(stopped);
  if (secret && !stopped) {
    await Promise.all(
      PORTS.filter((port) => !links.has(port)).map(async (port) => {
        if (!(await isListening(port)) || links.has(port)) return;
        const link = new ServerLink({
          port,
          secret,
          handle: (method, params, serverId) => controller.handle(method, params, serverId),
          onLost: (serverId) => controller.release(serverId),
          onChange: () => {
            if (!link.connected) forget();
            void showBadge();
          },
        });
        // A link that closes late must not remove its replacement.
        const forget = () => links.get(port) === link && links.delete(port);
        links.set(port, link);
        if (!(await link.connect())) forget();
      }),
    );
  }
  await showBadge();
}

function disconnect(): void {
  for (const link of links.values()) link.close();
  links.clear();
}

async function onMessage(m: any): Promise<unknown> {
  switch (m?.kind) {
    case 'approval':
      return getApproval(m.id);
    case 'answer':
      return answerApproval(m.id, m.approved === true);
    case 'overview': {
      const { secret, stopped } = await settings();
      const allowed = await allowedNotebooks();
      return {
        paired: Boolean(secret),
        stopped: Boolean(stopped),
        agents: [...links.values()].filter((l) => l.connected).length,
        notebooks: (await openNotebooks()).map((n) => ({ ...n, allowed: allowed.includes(n.ref) })),
      };
    }
    case 'pair':
      disconnect();
      await chrome.storage.local.set({ secret: String(m.secret).trim() });
      return connect();
    case 'allow':
      return setAllowed(String(m.ref), m.on === true);
    case 'stop':
      controller.stopped = m.on === true;
      await chrome.storage.local.set({ stopped: controller.stopped });
      if (controller.stopped) disconnect();
      return connect();
    default:
      return null;
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  // Only the extension's own pages may answer approvals or change settings.
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) return;
  onMessage(message).then(
    (r) => reply(r ?? null),
    () => reply(null),
  );
  return true;
});

listenForClosedWindows();
chrome.alarms.onAlarm.addListener(() => void connect());
void chrome.alarms.create('connect', { periodInMinutes: 0.5 });
chrome.runtime.onStartup.addListener(() => void connect());
void connect();
