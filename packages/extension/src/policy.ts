import type { Method, Question } from '@kkh/protocol';

export const MAX_FREE_DELETIONS = 5;

/** What the user must agree to. Kept here, out of the agent's reach. */
export function approvalFor(
  method: Method,
  params: Record<string, any>,
  context: {
    accelerator?: string | null;
    /** Cells of the user's that agents deleted lately without asking. */
    recentDeletions?: number;
    /** How many of the user's cells this edit deletes. */
    countedDeletions?: number;
  } = {},
): Question | null {
  const notebook = { label: 'Notebook', value: String(params.ref) };
  if (method === 'open') {
    return {
      title: 'Let agents use this notebook?',
      action: 'Allow',
      facts: [notebook, { label: 'They can', value: 'Read it, edit it, and run code in it' }],
      warning:
        'Code they run can use any data and secrets attached to this notebook. You can turn this off at any time from the toolbar button.',
    };
  }
  if (method === 'edit') {
    const count = (params.ops as { op: string }[]).filter((o) => o.op === 'delete').length;
    const recent = context.recentDeletions ?? 0;
    if (
      count > MAX_FREE_DELETIONS ||
      (context.countedDeletions && recent + count > MAX_FREE_DELETIONS)
    ) {
      const cells = `${count}${recent ? ' more' : ''} cell${count === 1 ? '' : 's'}`;
      return {
        title: `Delete ${cells}?`,
        action: `Delete ${cells}`,
        facts: [
          notebook,
          ...(recent ? [{ label: 'Already deleted', value: `${recent}, in the last hour` }] : []),
        ],
        tone: 'danger',
      };
    }
  }
  if (method === 'kernel' && params.action === 'restart') {
    return {
      title: 'Restart the kernel?',
      action: 'Restart',
      facts: [notebook],
      warning: 'All variables and loaded data will be lost. The cells stay.',
    };
  }
  if (method === 'environment') {
    const machine =
      params.accelerator && params.accelerator !== 'none'
        ? params.accelerator === 'tpu_v5e8'
          ? 'TPU v5e-8'
          : 'GPU T4 x2'
        : null;
    if (!machine && params.internet !== true) return null;
    return {
      title: machine
        ? `Switch this notebook to a ${machine.slice(0, 3)}?`
        : 'Turn on internet for this notebook?',
      action: machine ? 'Switch' : 'Turn on',
      facts: [
        notebook,
        ...(machine ? [{ label: 'Machine', value: machine }] : []),
        ...(params.internet ? [{ label: 'Internet', value: 'Turned on' }] : []),
      ],
      warning: [
        machine && 'Sessions started on it use your weekly quota.',
        params.internet &&
          'With internet, code can send the data attached to this notebook anywhere.',
      ]
        .filter(Boolean)
        .join(' '),
    };
  }
  if (method === 'session' && params.action === 'start') {
    const { accelerator } = context;
    if (accelerator?.toLowerCase() === 'none') return null;
    return {
      title: accelerator ? `Start a session on ${accelerator}?` : 'Start a session?',
      action: 'Start session',
      facts: [notebook, { label: 'Machine', value: accelerator ?? 'Could not be read' }],
      warning: accelerator
        ? 'This uses your weekly quota until the session stops.'
        : 'It may be a GPU or TPU, which would use your weekly quota.',
    };
  }
  return null;
}
