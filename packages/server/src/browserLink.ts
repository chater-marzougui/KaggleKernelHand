import { randomUUID } from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  EXTENSION_ORIGIN,
  HANDSHAKE_MS,
  KkhError,
  PING_MS,
  PORTS,
  PROTOCOL_VERSION,
  newNonce,
  proof,
  sameProof,
  type Message,
  type Method,
} from '@kkh/protocol';

interface Pending {
  resolve(value: unknown): void;
  reject(error: KkhError): void;
  timer: NodeJS.Timeout;
}

const lost = () =>
  new KkhError(
    'CONNECTION_LOST',
    'The connection to Chrome dropped, so the result is unknown.',
    'Read the notebook again to see what happened. Do not repeat the action blindly.',
  );

/** The server's end of the link to the Chrome extension. */
export class BrowserLink {
  readonly id = randomUUID();
  private wss?: WebSocketServer;
  private socket?: WebSocket;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private pinger?: NodeJS.Timeout;

  constructor(private readonly secret: string) {}

  get connected(): boolean {
    return this.socket !== undefined;
  }

  async start(): Promise<number> {
    for (const port of PORTS) {
      if (await this.listen(port)) {
        this.pinger = setInterval(() => this.send(this.socket, { t: 'ping' }), PING_MS);
        this.pinger.unref();
        return port;
      }
    }
    throw new Error(`Ports ${PORTS[0]}-${PORTS.at(-1)} are all in use.`);
  }

  private listen(port: number): Promise<boolean> {
    return new Promise((resolve, reject) => {
      const wss = new WebSocketServer({
        host: '127.0.0.1',
        port,
        maxPayload: 64 * 1024 * 1024,
        verifyClient: ({ origin }: { origin?: string }) => origin === EXTENSION_ORIGIN,
      });
      wss.once('listening', () => {
        this.wss = wss;
        // Later errors must not end the program.
        wss.on('error', () => {});
        resolve(true);
      });
      wss.once('error', (e: NodeJS.ErrnoException) =>
        e.code === 'EADDRINUSE' || e.code === 'EACCES' ? resolve(false) : reject(e),
      );
      wss.on('connection', (socket) => this.accept(socket));
    });
  }

  private accept(socket: WebSocket): void {
    const deadline = setTimeout(() => socket.close(), HANDSHAKE_MS);
    let expected: string | undefined;
    let authenticated = false;

    // Messages are handled one at a time, so the handshake cannot be raced.
    let queue = Promise.resolve();
    const onMessage = async (raw: string) => {
      const m = JSON.parse(raw) as Message;
      if (authenticated) return this.receive(m);
      if (m.t === 'hello' && m.v === PROTOCOL_VERSION && !expected && typeof m.nonce === 'string') {
        const nonce = newNonce();
        expected = await proof(this.secret, 'extension', m.nonce, nonce);
        this.send(socket, {
          t: 'challenge',
          v: PROTOCOL_VERSION,
          nonce,
          proof: await proof(this.secret, 'server', m.nonce, nonce),
        });
      } else if (m.t === 'auth' && expected && sameProof(m.proof, expected)) {
        authenticated = true;
        clearTimeout(deadline);
        this.socket?.close();
        this.dropPending();
        this.socket = socket;
        this.send(socket, { t: 'ready', serverId: this.id });
      } else {
        socket.close();
      }
    };
    socket.on('message', (raw) => {
      queue = queue.then(() => onMessage(String(raw))).catch(() => socket.close());
    });
    socket.on('error', () => socket.close());
    socket.on('close', () => {
      clearTimeout(deadline);
      if (this.socket === socket) {
        this.socket = undefined;
        this.dropPending();
      }
    });
  }

  private receive(m: Message): void {
    if (m.t !== 'res') return;
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.error) p.reject(KkhError.from(m.error));
    else p.resolve(m.result);
  }

  private dropPending(): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(lost());
    }
    this.pending.clear();
  }

  private send(socket: WebSocket | undefined, m: Message): void {
    if (socket?.readyState === socket?.OPEN) socket?.send(JSON.stringify(m));
  }

  /** Waits for the extension, which looks for servers every 30 seconds. */
  async waitForExtension(ms: number): Promise<boolean> {
    const end = Date.now() + ms;
    while (!this.connected && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
    return this.connected;
  }

  request(method: Method, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    const socket = this.socket;
    if (!socket) {
      return Promise.reject(
        new KkhError(
          'EXTENSION_NOT_CONNECTED',
          'The KaggleKernelHand Chrome extension is not connected.',
          'Ask the user to open Chrome, check the extension is installed, and paste the key from `kagglekernelhand pair` into it.',
        ),
      );
    }
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new KkhError(
            'TIMEOUT',
            `Chrome did not answer "${method}" in time, so the result is unknown.`,
            'Kaggle may be showing a message box: ask the user to look at the notebook tab, then read the notebook again.',
          ),
        );
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send(socket, { t: 'req', id, method, params });
    });
  }

  async close(): Promise<void> {
    clearInterval(this.pinger);
    this.dropPending();
    const wss = this.wss;
    if (!wss) return;
    for (const c of wss.clients) c.terminate();
    await new Promise((r) => wss.close(r));
  }
}
