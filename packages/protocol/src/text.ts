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

/** Keeps the start and end of long text, within the limit. */
export function shorten(full: string, limit: number, hint: string): string {
  if (full.length <= limit) return full;
  const note = `\n[... ${full.length} characters in total; ${hint} ...]\n`;
  const room = limit - note.length;
  return full.slice(0, Math.ceil(room / 2)) + note + full.slice(-Math.floor(room / 2));
}
