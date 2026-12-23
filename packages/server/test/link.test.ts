import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { EXTENSION_ORIGIN, KkhError, PORTS } from '@kkh/protocol';
import { BrowserLink } from '../src/browserLink';
import { ServerLink, isListening } from '../../extension/src/serverLink';

const SECRET = 'correct-key';
type Handler = (method: string, params: any, serverId: string) => Promise<unknown>;

describe('server and extension link', () => {
  let server: BrowserLink;
  let port: number;
  const open: { close(): unknown }[] = [];

  const extension = (
    handle: Handler,
    secret = SECRET,
    origin: string | null = EXTENSION_ORIGIN,
  ) => {
    const link = new ServerLink({
      port,
      secret,
      handle,
      onChange: () => {},
      createSocket: (url) =>
        new WebSocket(url, origin === null ? {} : { origin }) as unknown as globalThis.WebSocket,
    });
    open.push(link);
    return link;
  };

  beforeEach(async () => {
    server = new BrowserLink(SECRET);
    open.push(server);
    port = await server.start();
  });

  afterEach(async () => {
    await Promise.all(open.splice(0).map((x) => x.close()));
  });

  it('lets a paired extension answer a request', async () => {
    const link = extension(async (method, params) => ({ method, params }));
    expect(await link.connect()).toBe(true);
    expect(server.connected).toBe(true);
    expect(await server.request('read', { ref: 'a/b' }, 1000)).toEqual({
      method: 'read',
      params: { ref: 'a/b' },
    });
  });

  it('refuses a wrong key, and says that is the reason', async () => {
    const link = extension(async () => 1, 'wrong-key');
    expect(await link.connect()).toBe(false);
    expect(link.wrongKey).toBe(true);
    expect(server.connected).toBe(false);
  });

  it.each([['https://evil.example'], ['chrome-extension://someotherextension'], [null]])(
    'refuses origin %s',
    async (origin) => {
      expect(await extension(async () => 1, SECRET, origin).connect()).toBe(false);
      expect(server.connected).toBe(false);
    },
  );

  it('never sends the key, and closes on messages sent before authentication', async () => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`, { origin: EXTENSION_ORIGIN });
    const seen: string[] = [];
    socket.on('message', (m) => seen.push(String(m)));
    await new Promise((r) => socket.on('open', r));
    socket.send(JSON.stringify({ t: 'res', id: 1, result: 'forged' }));
    await new Promise((r) => socket.on('close', r));
    expect(seen.join()).not.toContain(SECRET);
    expect(server.connected).toBe(false);
  });

  it('fails pending requests when the connection drops', async () => {
    const link = extension(() => new Promise(() => {}));
    await link.connect();
    const pending = server.request('run', {}, 5000);
    link.close();
    await expect(pending).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
  });

  it('times out a request that gets no answer', async () => {
    await extension(() => new Promise(() => {})).connect();
    await expect(server.request('read', {}, 50)).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('keeps the code and advice of an error raised in the extension', async () => {
    await extension(async () => {
      throw new KkhError('CELL_CHANGED', 'Cell changed.', 'Read it again.');
    }).connect();
    await expect(server.request('edit', {}, 1000)).rejects.toMatchObject({
      code: 'CELL_CHANGED',
      message: 'Cell changed.',
      next: 'Read it again.',
    });
  });

  it('reports a missing extension', async () => {
    await expect(server.request('read', {}, 50)).rejects.toMatchObject({
      code: 'EXTENSION_NOT_CONNECTED',
    });
  });

  it('can be found with a plain request, which reveals nothing', async () => {
    expect(await isListening(port)).toBe(true);
    const body = await (await fetch(`http://127.0.0.1:${port}`)).text();
    expect(body).not.toContain(SECRET);
    expect(body).not.toContain(server.id);
    await server.close();
    expect(await isListening(port)).toBe(false);
  });

  it('gives a second server the next free port', async () => {
    const second = new BrowserLink(SECRET);
    open.push(second);
    const other = await second.start();
    expect(PORTS).toContain(other);
    expect(other).not.toBe(port);
  });
});
