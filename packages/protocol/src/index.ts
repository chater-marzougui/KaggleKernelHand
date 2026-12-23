export * from './auth';
export * from './text';

export const PROTOCOL_VERSION = 1;
export const PORTS = [47821, 47822, 47823, 47824, 47825];
/** Fixed by the public key in the extension's manifest. */
export const EXTENSION_ID = 'dbmmndlbfbgjhhedanmbonmennkhehhi';
export const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}`;
export const HANDSHAKE_MS = 5000;
export const PING_MS = 20_000;
export const APPROVAL_MS = 120_000;

export type ErrorCode =
  | 'EXTENSION_NOT_CONNECTED'
  | 'CONNECTION_LOST'
  | 'NOTEBOOK_NOT_OPEN'
  | 'NOTEBOOK_BUSY'
  | 'NO_SESSION'
  | 'CELL_CHANGED'
  | 'STALE_HANDLE'
  | 'SAVE_PENDING'
  | 'USER_ACTION_NEEDED'
  | 'APPROVAL_DENIED'
  | 'APPROVAL_UNAVAILABLE'
  | 'CLI_MISSING'
  | 'KAGGLE_AUTH'
  | 'KAGGLE_ERROR'
  | 'KAGGLE_UI_CHANGED'
  | 'INVALID_REQUEST'
  | 'STOPPED'
  | 'TIMEOUT'
  | 'INTERNAL';

export interface WireError {
  code: ErrorCode;
  message: string;
  next: string;
}

/** A failure the agent can act on: what went wrong, and what to do next. */
export class KkhError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly next: string,
  ) {
    super(message);
  }
  static from(e: unknown): KkhError {
    if (e instanceof KkhError) return e;
    const w = e as Partial<WireError> | null;
    if (w?.code && w.message) return new KkhError(w.code, w.message, w.next ?? '');
    return new KkhError(
      'INTERNAL',
      e instanceof Error ? e.message : String(e),
      'Read the notebook again before retrying.',
    );
  }
  toWire(): WireError {
    return { code: this.code, message: this.message, next: this.next };
  }
}

export type Method =
  | 'status'
  | 'open'
  | 'read'
  | 'edit'
  | 'run'
  | 'output'
  | 'exec'
  | 'kernel'
  | 'session'
  | 'approve'
  | 'environment'
  | 'inputs';

export type Message =
  | { t: 'hello'; v: number; nonce: string }
  | { t: 'challenge'; v: number; nonce: string; proof: string }
  | { t: 'auth'; proof: string }
  | { t: 'ready'; serverId: string }
  | { t: 'req'; id: number; method: Method; params: Record<string, unknown> }
  | { t: 'res'; id: number; result?: unknown; error?: WireError }
  | { t: 'ping' }
  | { t: 'pong' };

/** A question for the user. The button says what it does, such as "Upload 2 files". */
export interface Question {
  title: string;
  action: string;
  facts: { label: string; value: string }[];
  warning?: string;
  tone?: 'normal' | 'danger';
}

export type Accelerator = 'none' | 'gpu_t4x2' | 'tpu_v5e8';

export type InputsRequest =
  | { action: 'list' }
  | { action: 'attach'; url: string; label: string }
  | { action: 'detach'; title: string };

export type CellType = 'code' | 'markdown';

export type EditOp =
  | { op: 'insert'; after: string; type: CellType; source: string }
  | { op: 'replace'; cell: string; hash: string; source: string }
  | { op: 'move'; cell: string; hash: string; after: string }
  | { op: 'delete'; cell: string; hash: string };

export interface OutputView {
  /** Joined text of the cell's outputs, shortened if long. */
  text: string;
  /** Full length of the text in characters. */
  length: number;
  truncated: boolean;
  /** Images, fetched one at a time by index. */
  images: { index: number; mime: string }[];
  error?: string;
}

export interface CellView {
  cell: string;
  hash: string;
  type: string;
  source: string;
  executionCount: number | null;
  output?: OutputView;
}

export interface SaveState {
  pending: number;
  unknown: number;
  lastSavedAt: number | null;
}
