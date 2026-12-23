import {
  HANDSHAKE_MS,
  KkhError,
  PROTOCOL_VERSION,
  newNonce,
  proof,
  sameProof,
  type Message,
  type Method,
} from '@kkh/protocol';

interface Options {
  port: number;
  secret: string;
  handle(method: Method, params: Record<string, unknown>, serverId: string): Promise<unknown>;
  onChange(): void;
  onLost?(serverId: string): void;
  createSocket?(url: string): WebSocket;
}

/**
 * Checks for a server with an ordinary request before opening a WebSocket.
 * Chrome lists every refused WebSocket as an error of the extension, and there
 * is nothing wrong when no agent is running.
 */
export async function isListening(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/`, {
      cache: 'no-store',
      credentials: 'omit',
      signal: AbortSignal.timeout(2000),
    });
    return true;
  } catch {
    return false;
  }
}

/** The extension's end of the link to one MCP server. */
export class ServerLink {
  connected = false;
  /** The server is there, but was paired with a different key. */
  wrongKey = false;
  private socket?: WebSocket;

  constructor(private readonly o: Options) {}

  /** Resolves true once both sides have proved they hold the pairing key. */
  connect(): Promise<boolean> {
    const url = `ws://127.0.0.1:${this.o.port}`;
    const socket = (this.o.createSocket ?? ((u) => new WebSocket(u)))(url);
    this.socket = socket;
    const nonce = newNonce();
    let trusted = false;
    let serverId = '';

    return new Promise((resolve) => {
      const deadline = setTimeout(() => socket.close(), HANDSHAKE_MS);
      const send = (m: Message) => {
        if (socket.readyState === 1) socket.send(JSON.stringify(m));
      };

      const onMessage = async (m: Message) => {
        if (m.t === 'challenge' && !trusted) {
          const expected = await proof(this.o.secret, 'server', nonce, m.nonce);
          if (!sameProof(m.proof, expected)) {
            this.wrongKey = true;
            return socket.close();
          }
          trusted = true;
          send({ t: 'auth', proof: await proof(this.o.secret, 'extension', nonce, m.nonce) });
        } else if (m.t === 'ready' && trusted && !this.connected) {
          clearTimeout(deadline);
          serverId = m.serverId;
          this.connected = true;
          this.o.onChange();
          resolve(true);
        } else if (m.t === 'ping' && this.connected) {
          send({ t: 'pong' });
        } else if (m.t === 'req' && this.connected) {
          // Not awaited: a long run must not hold up an interrupt.
          this.o.handle(m.method, m.params, serverId).then(
            (result) => send({ t: 'res', id: m.id, result: result ?? null }),
            (e) => send({ t: 'res', id: m.id, error: KkhError.from(e).toWire() }),
          );
        }
      };

      let queue = Promise.resolve();
      socket.addEventListener('open', () => send({ t: 'hello', v: PROTOCOL_VERSION, nonce }));
      socket.addEventListener('message', (e) => {
        queue = queue
          .then(() => onMessage(JSON.parse(String(e.data)) as Message))
          .catch(() => socket.close());
      });
      socket.addEventListener('error', () => {});
      socket.addEventListener('close', () => {
        clearTimeout(deadline);
        const was = this.connected;
        this.connected = false;
        if (was) {
          this.o.onLost?.(serverId);
          this.o.onChange();
        }
        resolve(false);
      });
    });
  }

  close(): void {
    this.socket?.close();
  }
}
