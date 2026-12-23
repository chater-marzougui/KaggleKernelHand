import { APPROVAL_MS } from '@kkh/protocol';
import type { ApprovalRequest } from './policy';

interface Waiting {
  request: ApprovalRequest;
  answer(approved: boolean): void;
}
const waiting = new Map<string, Waiting>();
const byWindow = new Map<number, string>();

/** Opens a small window with the question. Closing it, or 2 minutes, means no. */
export async function askUser(request: ApprovalRequest): Promise<boolean> {
  const id = crypto.randomUUID();
  let windowId: number | undefined;
  const answered = new Promise<boolean>((resolve) => waiting.set(id, { request, answer: resolve }));
  const timer = setTimeout(() => answerApproval(id, false), APPROVAL_MS);
  try {
    const popup = await chrome.windows.create({
      url: `approve.html#${id}`,
      type: 'popup',
      width: 440,
      height: 380,
      focused: true,
    });
    windowId = popup?.id;
    if (windowId !== undefined) byWindow.set(windowId, id);
    return await answered;
  } finally {
    clearTimeout(timer);
    waiting.delete(id);
    if (windowId !== undefined) {
      byWindow.delete(windowId);
      chrome.windows.remove(windowId).catch(() => {});
    }
  }
}

export const getApproval = (id: string) => waiting.get(id)?.request ?? null;
export const answerApproval = (id: string, approved: boolean) => waiting.get(id)?.answer(approved);

export function listenForClosedWindows(): void {
  chrome.windows.onRemoved.addListener((windowId) => {
    const id = byWindow.get(windowId);
    if (id) answerApproval(id, false);
  });
}
