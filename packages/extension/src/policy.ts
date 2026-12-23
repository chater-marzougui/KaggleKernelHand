import type { Method, Question } from '@kkh/protocol';

export const MAX_FREE_DELETIONS = 5;

/** What the user must agree to. Kept here, out of the agent's reach. */
export function approvalFor(
  method: Method,
  params: Record<string, any>,
  context: { accelerator?: string | null } = {},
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
    if (count > MAX_FREE_DELETIONS) {
      return {
        title: `Delete ${count} cells?`,
        action: `Delete ${count} cells`,
        facts: [notebook],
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
  if (method === 'environment' && params.accelerator && params.accelerator !== 'none') {
    const name = params.accelerator === 'tpu_v5e8' ? 'TPU v5e-8' : 'GPU T4 x2';
    return {
      title: `Switch this notebook to a ${name.slice(0, 3)}?`,
      action: 'Switch',
      facts: [notebook, { label: 'Machine', value: name }],
      warning: 'Sessions started on it use your weekly quota.',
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
