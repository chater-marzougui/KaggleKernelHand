import { cleanText, shorten, type OutputView } from '@kkh/protocol';

export { cleanText };

export const TEXT_LIMIT = 4000;

const join = (v: unknown): string =>
  Array.isArray(v) ? v.join('') : typeof v === 'string' ? v : '';

const imageMime = (data: Record<string, unknown> | undefined) =>
  Object.keys(data ?? {}).find((m) => m === 'image/png' || m === 'image/jpeg');

export function outputText(outputs: any[]): string {
  const parts = outputs.map((o, index) => {
    if (o.output_type === 'stream') return join(o.text);
    if (o.output_type === 'error') {
      return (o.traceback ?? []).join('\n') || `${o.ename}: ${o.evalue}`;
    }
    if (imageMime(o.data)) return `[image ${index}]`;
    return join(o.data?.['text/plain']);
  });
  let all = '';
  for (const part of parts) {
    if (!part) continue;
    if (all && !all.endsWith('\n')) all += '\n';
    all += part;
  }
  return cleanText(all);
}

export function viewOutputs(outputs: any[]): OutputView {
  const full = outputText(outputs);
  const failed = outputs.find((o) => o.output_type === 'error');
  const text = shorten(full, TEXT_LIMIT, 'use cell_output to read the rest');
  return {
    text,
    length: full.length,
    truncated: text !== full,
    images: outputs.flatMap((o, index) => {
      const mime = imageMime(o.data);
      return mime ? [{ index, mime }] : [];
    }),
    ...(failed && { error: cleanText(`${failed.ename}: ${failed.evalue}`).slice(0, 500) }),
  };
}

export function imageAt(outputs: any[], index: number): { mime: string; data: string } | null {
  const data = outputs[index]?.data;
  const mime = imageMime(data);
  return mime ? { mime, data: join(data[mime]).replace(/\s/g, '') } : null;
}
