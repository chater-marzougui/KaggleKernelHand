import type { OutputView } from '@kkh/protocol';

export const TEXT_LIMIT = 4000;

/** Removes Kaggle session URLs, JWTs and API tokens. */
export function scrub(s: string): string {
  return s
    .replace(/\/k\/[^\s"'<>]*?\/proxy/g, '/k/[removed]/proxy')
    .replace(/eyJ[\w-]{5,}\.[\w-]*\.[\w.-]*/g, '[removed]')
    .replace(/KGAT_[\w-]+/g, '[removed]');
}

export function cleanText(s: string): string {
  const plain = s
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\r+\n/g, '\n');
  const lines = plain.split('\n').map((line) => {
    if (!line.includes('\r')) return line;
    // A progress bar redraws one line; only its last state matters.
    return line.split('\r').filter(Boolean).at(-1) ?? '';
  });
  return scrub(lines.join('\n'));
}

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
  let text = full;
  if (full.length > TEXT_LIMIT) {
    const note = `\n[... ${full.length} characters in total; use cell_output to read the rest ...]\n`;
    const room = TEXT_LIMIT - note.length;
    text = full.slice(0, Math.ceil(room / 2)) + note + full.slice(-Math.floor(room / 2));
  }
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
