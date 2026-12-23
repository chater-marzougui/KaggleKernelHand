import type { Method } from '@kkh/protocol';

export interface ApprovalRequest {
  title: string;
  details: string[];
}

export const MAX_FREE_DELETIONS = 5;

/** What the user must agree to. Kept here, out of the agent's reach. */
export function approvalFor(
  method: Method,
  params: Record<string, any>,
  context: { accelerator?: string | null } = {},
): ApprovalRequest | null {
  const notebook = `Notebook: ${params.ref}`;
  if (method === 'open') {
    return {
      title: 'Let agents use this notebook?',
      details: [
        notebook,
        'Agents will be able to read and edit it, and run code in it, until you turn it off in the extension.',
        'Code they run can use any data and secrets attached to the notebook.',
      ],
    };
  }
  if (method === 'edit') {
    const count = (params.ops as { op: string }[]).filter((o) => o.op === 'delete').length;
    if (count > MAX_FREE_DELETIONS) {
      return { title: `Delete ${count} cells?`, details: [notebook] };
    }
  }
  if (method === 'kernel' && params.action === 'restart') {
    return {
      title: 'Restart the kernel?',
      details: [notebook, 'All variables and loaded data will be lost. The cells stay.'],
    };
  }
  if (method === 'environment' && params.accelerator && params.accelerator !== 'none') {
    return {
      title: 'Turn on a GPU or TPU for this notebook?',
      details: [
        notebook,
        `Accelerator: ${params.accelerator}. Sessions started with it use your weekly quota.`,
      ],
    };
  }
  if (method === 'session' && params.action === 'start') {
    const { accelerator } = context;
    if (accelerator?.toLowerCase() === 'none') return null;
    return {
      title: 'Start a session that may use GPU or TPU time?',
      details: [
        notebook,
        accelerator
          ? `Accelerator: ${accelerator}. This uses your weekly quota.`
          : 'The accelerator setting could not be read, so this may use your weekly quota.',
      ],
    };
  }
  return null;
}
