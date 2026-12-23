import { PORTS } from '@kkh/protocol';
import { answerApproval, declineAll, getApproval, listenForClosedWindows } from './approvals';
import { allowedNotebooks, chromeBrowser, openNotebooks, setAllowed } from './chromeBrowser';
import { Controller, type Activity } from './controller';
import { ServerLink, isListening } from './serverLink';

const controller = new Controller(chromeBrowser);
const links = new Map<number, ServerLink>();

const settings = async () =>
  (await chrome.storage.local.get(['secret', 'stopped'])) as { secret?: string; stopped?: boolean };

/** Kept until Chrome closes. Never sent anywhere. */
type Entry = Activity & { at: number };
let saving = Promise.resolve();
const history = async (): Promise<Entry[]> =>
  ((await chrome.storage.session.get('activity')) as { activity?: Entry[] }).activity ?? [];
controller.onActivity = (a) => {
  // One at a time, so two entries at once are both kept.
  saving = saving
    .then(async () => {
      const activity = [{ ...a, at: Date.now() }, ...(await history())].slice(0, 30);
      await chrome.storage.session.set({ activity });
    })
    .catch(() => {});
};
// Written so that an open popup notices.
controller.onBusy = (busy) => void chrome.storage.session.set({ busy });

let wrongKey = false;
const icons = (name: string) => ({
  16: `icons/${name}-16.png`,
  32: `icons/${name}-32.png`,
});

async function showState(): Promise<void> {
  const { secret, stopped } = await settings();
  const agents = [...links.values()].filter((l) => l.connected).length;
  const text = !secret ? '1' : stopped ? '' : wrongKey && !agents ? '!' : '';
  await chrome.action.setIcon({ path: icons(stopped ? 'stopped' : 'icon') });
  await chrome.action.setBadgeText({ text });
  await chrome.action.setBadgeBackgroundColor({ color: '#ffc53d' });
  await chrome.action.setBadgeTextColor({ color: '#1f1b4d' });
  await chrome.action.setTitle({
    title: `KaggleKernelHand: ${
      !secret
        ? 'not set up yet'
        : stopped
          ? 'agents are stopped'
          : agents
            ? 'agent connected'
            : 'waiting for an agent'
    }`,
  });
  await chrome.storage.session.set({ agents });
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
            void showState();
          },
        });
        // A link that closes late must not remove its replacement.
        const forget = () => links.get(port) === link && links.delete(port);
        links.set(port, link);
        if (await link.connect()) wrongKey = false;
        else {
          forget();
          if (link.wrongKey) wrongKey = true;
        }
      }),
    );
  }
  await showState();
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
        wrongKey: wrongKey && links.size === 0,
        busy: controller.busy,
        activity: await history(),
        agents: [...links.values()].filter((l) => l.connected).length,
        notebooks: (await openNotebooks()).map((n) => ({ ...n, allowed: allowed.includes(n.ref) })),
      };
    }
    case 'details':
      return controller.overview(Number(m.tabId));
    case 'show': {
      const tab = await chrome.tabs.update(Number(m.tabId), { active: true });
      if (tab) await chrome.windows.update(tab.windowId, { focused: true });
      return null;
    }
    case 'pair':
      disconnect();
      wrongKey = false;
      await chrome.storage.local.set({ secret: String(m.secret).trim() });
      return connect();
    case 'allow':
      return setAllowed(String(m.ref), m.on === true);
    case 'stop':
      controller.stopped = m.on === true;
      await chrome.storage.local.set({ stopped: controller.stopped });
      if (controller.stopped) {
        declineAll();
        disconnect();
      }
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
