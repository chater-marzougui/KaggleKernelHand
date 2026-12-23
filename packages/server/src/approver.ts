import { APPROVAL_MS, KkhError, type Question } from '@kkh/protocol';
import type { BrowserLink } from './browserLink';

/** Asks the user: in Chrome if it is connected, else through the agent's own prompt. */
export async function requireApproval(
  link: Pick<BrowserLink, 'request' | 'connected'>,
  context: any,
  question: Question,
): Promise<void> {
  if (!(await ask(link, context, question))) {
    throw new KkhError(
      'APPROVAL_DENIED',
      `The user did not approve: ${question.title}`,
      'Do not ask again unless the user tells you to. Suggest another way forward.',
    );
  }
}

async function ask(
  link: Pick<BrowserLink, 'request' | 'connected'>,
  context: any,
  question: Question,
): Promise<boolean> {
  if (link.connected) {
    const r: any = await link.request('approve', { ...question }, APPROVAL_MS + 10_000);
    return r?.approved === true;
  }
  let answer: any;
  try {
    answer = await context.mcpReq.elicitInput(
      {
        mode: 'form',
        message: [
          question.title,
          ...question.facts.map((f) => `${f.label}: ${f.value.replaceAll('\n', ', ')}`),
          question.warning ?? '',
        ]
          .join('\n')
          .trim(),
        requestedSchema: {
          type: 'object',
          properties: { approve: { type: 'boolean', title: question.action } },
          required: ['approve'],
        },
      },
      { timeout: APPROVAL_MS },
    );
  } catch {
    throw new KkhError(
      'APPROVAL_UNAVAILABLE',
      `This needs the user's approval, and there is no way to ask: ${question.title}`,
      'Ask the user to open Chrome with the KaggleKernelHand extension connected, then try again.',
    );
  }
  return answer.action === 'accept' && answer.content?.approve === true;
}
