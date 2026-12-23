import { describe, expect, it } from 'vitest';
import { cleanText, viewOutputs } from '../src/adapters/outputs';

const stream = (t: string | string[]) => ({ output_type: 'stream', text: t });

describe('outputs', () => {
  it('keeps the start and end of long text and says how long it was', () => {
    const v = viewOutputs([stream('START' + 'x'.repeat(50_000) + 'END')]);
    expect(v.text.length).toBeLessThanOrEqual(4000);
    expect(v.text.startsWith('START')).toBe(true);
    expect(v.text.endsWith('END')).toBe(true);
    expect(v).toMatchObject({ truncated: true, length: 50_008 });
  });

  it('collapses progress bars to their last state', () => {
    expect(cleanText('10%\r50%\r100%\ndone\r\n')).toBe('100%\ndone\n');
    expect(cleanText('10%\r50%\r')).toBe('50%');
  });

  it('removes colour codes', () => {
    expect(cleanText('\u001b[0;31mError\u001b[0m')).toBe('Error');
  });

  it('removes session credentials', () => {
    const jwt = 'eyJhbGciOiJkaXIi.eyJzdWIiOiIxIn0.c2lnbmF0dXJl';
    const out = cleanText(
      `https://kkb-production.jupyter-proxy.kaggle.net/k/123/${jwt}/proxy/api and ${jwt} KGAT_abcdef0123456789`,
    );
    expect(out).not.toMatch(/eyJ|KGAT_a|\/k\/123/);
  });

  it('removes a credential that sits where long text is cut', () => {
    const jwt = 'eyJhbGciOiJkaXIi.eyJzdWIiOiIxIn0.c2lnbmF0dXJl';
    for (let pad = 1900; pad < 2000; pad += 7) {
      expect(viewOutputs([stream('x'.repeat(pad) + jwt + 'y'.repeat(9000))]).text).not.toContain(
        'eyJ',
      );
    }
  });

  it('lists images without including them, and joins results and errors', () => {
    const v = viewOutputs([
      stream(['a\n', 'b\n']),
      { output_type: 'display_data', data: { 'image/png': 'QUJD', 'text/plain': '<Figure>' } },
      { output_type: 'execute_result', data: { 'text/plain': '42', 'text/html': '<b>42</b>' } },
      { output_type: 'error', ename: 'ValueError', evalue: 'bad', traceback: ['trace'] },
    ]);
    expect(v.images).toEqual([{ index: 1, mime: 'image/png' }]);
    expect(v.text).toBe('a\nb\n[image 1]\n42\ntrace');
    expect(v.error).toBe('ValueError: bad');
    expect(JSON.stringify(v)).not.toContain('QUJD');
  });
});
