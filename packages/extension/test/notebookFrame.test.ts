import { describe, expect, it, vi } from 'vitest';
import { createNotebookAdapter } from '../src/adapters/notebookFrame';
import { fakeJupyter, text } from './fakeJupyter';

const setup = (sources: (string | [string, string])[] = ['a', 'b', 'c'], gap = 0) => {
  const fake = fakeJupyter(sources);
  const nb = createNotebookAdapter(fake.win, { deleteGapMs: gap });
  return { ...fake, nb, sources: () => fake.cells.map((c) => c.source) };
};

describe('reading', () => {
  it('gives each cell a stable handle and a hash of its content', () => {
    const { nb, cells } = setup();
    const first = nb.read().cells;
    expect(first.map((c) => c.source)).toEqual(['a', 'b', 'c']);
    expect(new Set(first.map((c) => c.cell)).size).toBe(3);
    cells[1]!.source = 'changed';
    const second = nb.read().cells;
    expect(second.map((c) => c.cell)).toEqual(first.map((c) => c.cell));
    expect(second[0]!.hash).toBe(first[0]!.hash);
    expect(second[1]!.hash).not.toBe(first[1]!.hash);
  });
});

describe('editing', () => {
  it('applies a batch in order', async () => {
    const { nb, sources } = setup();
    const [a, b, c] = nb.read().cells as any;
    const r = await nb.edit([
      { op: 'insert', after: a.cell, type: 'code', source: 'a1' },
      { op: 'insert', after: a.cell, type: 'code', source: 'a2' },
      { op: 'replace', cell: b.cell, hash: b.hash, source: 'B' },
      { op: 'move', cell: c.cell, hash: c.hash, after: 'start' },
      { op: 'insert', after: 'end', type: 'markdown', source: '# end' },
    ]);
    expect(sources()).toEqual(['c', 'a', 'a1', 'a2', 'B', '# end']);
    expect(r.cells.map((x) => x.source)).toEqual(['a1', 'a2', 'B', 'c', '# end']);
  });

  it.each([
    ['start', ['b', 'a', 'c']],
    ['0', ['a', 'b', 'c']],
    ['2', ['a', 'c', 'b']],
  ])('moves the middle cell after %s', async (after, expected) => {
    const { nb, sources } = setup();
    const cells = nb.read().cells;
    const b = cells[1]!;
    const target = after === 'start' ? after : cells[Number(after)]!.cell;
    await nb.edit([{ op: 'move', cell: b.cell, hash: b.hash, after: target }]);
    expect(sources()).toEqual(expected);
  });

  it('refuses the whole batch if the user changed a cell since it was read', async () => {
    const { nb, cells, sources } = setup();
    const [a, b] = nb.read().cells as any;
    cells[1]!.source = 'typed by the user';
    const edit = nb.edit([
      { op: 'replace', cell: a.cell, hash: a.hash, source: 'A' },
      { op: 'replace', cell: b.cell, hash: b.hash, source: 'B' },
    ]);
    await expect(edit).rejects.toMatchObject({ code: 'CELL_CHANGED' });
    await expect(edit).rejects.toThrow('typed by the user');
    expect(sources()).toEqual(['a', 'typed by the user', 'c']);
  });

  it('refuses handles from an earlier page load', async () => {
    const old = setup().nb.read().cells[0]!;
    const { nb, sources } = setup();
    await expect(nb.edit([{ op: 'delete', cell: old.cell, hash: old.hash }])).rejects.toMatchObject(
      { code: 'STALE_HANDLE' },
    );
    expect(sources()).toEqual(['a', 'b', 'c']);
  });

  it('refuses a handle whose cell is gone, and two changes to one cell', async () => {
    const { nb, cells } = setup();
    const [a, b] = nb.read().cells as any;
    cells.splice(0, 1);
    await expect(nb.edit([{ op: 'delete', cell: a.cell, hash: a.hash }])).rejects.toMatchObject({
      code: 'STALE_HANDLE',
    });
    await expect(
      nb.edit([
        { op: 'replace', cell: b.cell, hash: b.hash, source: 'x' },
        { op: 'delete', cell: b.cell, hash: b.hash },
      ]),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });

  it('counts real changes only', async () => {
    const { nb } = setup();
    const [a, b] = nb.read().cells as any;
    await nb.edit([{ op: 'replace', cell: a.cell, hash: a.hash, source: 'a' }]);
    await nb.edit([{ op: 'replace', cell: a.cell, hash: 'old', source: 'A' }]).catch(() => {});
    await nb.edit([{ op: 'move', cell: b.cell, hash: b.hash, after: a.cell }]);
    expect(nb.state().revision).toBe(0);
    await nb.edit([{ op: 'replace', cell: a.cell, hash: a.hash, source: 'A' }]);
    expect(nb.state().revision).toBe(1);
  });

  it('spaces deletions out and stops if a cell changes meanwhile', async () => {
    const { nb, cells, sources } = setup(['a', 'b', 'c'], 200);
    const ops = nb.read().cells.map((c) => ({ op: 'delete' as const, cell: c.cell, hash: c.hash }));
    const edit = nb.edit(ops);
    await vi.waitFor(() => expect(cells.length).toBe(2));
    cells.find((c) => c.source === 'c')!.source = 'user typing';
    await expect(edit).rejects.toMatchObject({ code: 'CELL_CHANGED' });
    expect(sources()).toEqual(['user typing']);
  });
});

describe('running', () => {
  it('returns output and restores the cell the user was on', async () => {
    const { nb, behaviour, content } = setup();
    behaviour.run = async (c) => {
      c.outputs = [text(`ran ${c.source}`)];
      c.executionCount = 7;
      return true;
    };
    const r = await nb.run({ cells: [nb.read().cells[2]!.cell], waitMs: 500 });
    expect(r.cells[0]).toMatchObject({
      status: 'ok',
      executionCount: 7,
      output: { text: 'ran c' },
    });
    expect(content.activeCellIndex).toBe(0);
  });

  it('stops at the first error', async () => {
    const { nb, behaviour } = setup();
    const ran: string[] = [];
    behaviour.run = async (c) => {
      ran.push(c.source);
      return c.source !== 'b';
    };
    const r = await nb.run({ cells: nb.read().cells.map((c) => c.cell), waitMs: 500 });
    expect(r.cells.map((c) => c.status)).toEqual(['ok', 'error', 'not_run']);
    expect(ran).toEqual(['a', 'b']);
  });

  it('returns "running" with the output so far when time is up, without starting it twice', async () => {
    const { nb, behaviour } = setup();
    let starts = 0;
    let finish!: (ok: boolean) => void;
    behaviour.run = (c) => {
      starts++;
      c.outputs = [text('step 1\n')];
      return new Promise((r) => (finish = r));
    };
    const [a, b] = nb.read().cells;
    const r = await nb.run({ cells: [a!.cell, b!.cell], waitMs: 30 });
    expect(r.cells.map((c) => c.status)).toEqual(['running', 'not_run']);
    expect(r.cells[0]!.output!.text).toBe('step 1\n');
    const again = await nb.run({ cells: [a!.cell], waitMs: 30 });
    expect(again.cells[0]!.status).toBe('running');
    expect(starts).toBe(1);
    expect(nb.output({ cell: a!.cell }).status).toBe('running');
    finish(true);
    await new Promise((r) => setTimeout(r));
    expect(nb.output({ cell: a!.cell }).status).toBe('ok');
  });

  it('needs a session, and a code cell', async () => {
    const { nb, panel } = setup(['a', ['markdown', '# m']]);
    const [a, m] = nb.read().cells;
    await expect(nb.run({ cells: [m!.cell], waitMs: 9 })).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
    panel.sessionContext.session = null;
    await expect(nb.run({ cells: [a!.cell], waitMs: 9 })).rejects.toMatchObject({
      code: 'NO_SESSION',
    });
    await expect(nb.exec({ code: '1', waitMs: 9 })).rejects.toMatchObject({ code: 'NO_SESSION' });
    await expect(nb.kernel({ action: 'interrupt' })).rejects.toMatchObject({ code: 'NO_SESSION' });
  });

  it('runs code on the kernel and collects its output', async () => {
    const { nb, kernel } = setup();
    kernel.requestExecute = () => {
      const f: any = {};
      f.done = (async () => {
        await null;
        f.onIOPub({ header: { msg_type: 'stream' }, content: { name: 'stdout', text: '43' } });
        f.onIOPub({ header: { msg_type: 'status' }, content: { execution_state: 'idle' } });
        return { content: { status: 'ok' } };
      })();
      return f;
    };
    expect(await nb.exec({ code: 'print(43)', waitMs: 500 })).toMatchObject({
      status: 'ok',
      output: { text: '43' },
    });
  });
});

describe('output', () => {
  it('pages through long text and returns one image on request', () => {
    const { nb, cells } = setup();
    cells[0]!.outputs = [
      text('x'.repeat(5000) + 'NEEDLE'),
      { output_type: 'display_data', data: { 'image/png': 'QUJD' } },
    ];
    const cell = nb.read().cells[0]!.cell;
    expect(nb.output({ cell, offset: 4998 }).output.text).toContain('xxNEEDLE');
    expect(nb.output({ cell, image: 1 }).image).toEqual({ mime: 'image/png', data: 'QUJD' });
    expect(() => nb.output({ cell, image: 0 })).toThrow('no image 0');
  });
});

it('says when Kaggle has changed', () => {
  const nb = createNotebookAdapter({} as any);
  expect(nb.probe()).toBe(false);
  expect(() => nb.read()).toThrow(expect.objectContaining({ code: 'KAGGLE_UI_CHANGED' }));
});
