import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { KkhError, scrub } from '@kkh/protocol';

const URL_MCP = 'https://www.kaggle.com/mcp';

/** The token is read where the Kaggle CLI keeps it, and stays in this file. */
function readToken(): string | null {
  const env = process.env.KAGGLE_API_TOKEN?.trim();
  if (env) return env;
  const folder = process.env.KAGGLE_CONFIG_DIR ?? join(homedir(), '.kaggle');
  try {
    return readFileSync(join(folder, 'access_token'), 'utf8').trim() || null;
  } catch {
    return null;
  }
}

const authError = (message: string) =>
  new KkhError(
    'KAGGLE_AUTH',
    message,
    'Ask the user to create a token at kaggle.com/settings/api and save it in ~/.kaggle/access_token, or run `kaggle auth login`.',
  );
const failure = (message: string, next = 'Check the request, then try once more.') =>
  new KkhError('KAGGLE_ERROR', scrub(message).slice(0, 1500), next);

export interface OfficialTool {
  name: string;
  description?: string;
  inputSchema?: any;
}

/** Client for Kaggle's official MCP server. */
export class Official {
  private toolList?: Promise<OfficialTool[]>;

  constructor(
    private readonly o: { fetch: typeof fetch; token(): string | null } = {
      fetch: globalThis.fetch,
      token: readToken,
    },
  ) {}

  private async rpc(method: string, params: object): Promise<any> {
    const token = this.o.token();
    if (!token) throw authError('No Kaggle API token was found.');
    let response: Response;
    let body: string;
    try {
      response = await this.o.fetch(URL_MCP, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(90_000),
      });
      body = await response.text();
    } catch {
      throw failure(
        'Kaggle could not be reached, so the result is unknown.',
        'Check the connection. If this was a save or a run, look at its state before repeating it.',
      );
    }
    if (response.status === 401) throw authError('Kaggle did not accept the API token.');
    if (!response.ok) throw failure(`Kaggle answered with status ${response.status}.`);
    const line = body.split('\n').find((l) => l.startsWith('data:'));
    const message = JSON.parse(line ? line.slice(5) : body);
    if (message.error) throw failure(message.error.message ?? 'Kaggle refused the request.');
    return message.result;
  }

  /** Calls one tool and returns its parsed answer. */
  async call(name: string, request: object = {}): Promise<any> {
    const result = await this.rpc('tools/call', { name, arguments: { request } });
    const text: string = result.content?.map((c: any) => c.text ?? '').join('') ?? '';
    if (result.isError) {
      if (/Permission '.*' was denied/.test(text)) {
        throw failure(
          `Kaggle says: ${text}. That item does not exist, or this account may not use it.`,
          'Check the name.',
        );
      }
      throw failure(text || 'Kaggle reported an error without details.');
    }
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      return { text };
    }
  }

  tools(): Promise<OfficialTool[]> {
    this.toolList ??= this.rpc('tools/list', {}).then((r) => r.tools);
    this.toolList.catch(() => (this.toolList = undefined));
    return this.toolList;
  }

  /** Downloads from an address Kaggle has just given us. No token is sent. */
  async download(url: string): Promise<Uint8Array> {
    const { hostname, protocol } = new URL(url);
    const ours = /(^|\.)(kaggleusercontent\.com|kaggle\.com|googleapis\.com)$/.test(hostname);
    if (protocol !== 'https:' || !ours) throw failure('Kaggle gave an unexpected file address.');
    const r = await this.o.fetch(url, { signal: AbortSignal.timeout(600_000) }).catch(() => null);
    if (!r?.ok) throw failure('The file could not be downloaded.');
    return new Uint8Array(await r.arrayBuffer());
  }
}
