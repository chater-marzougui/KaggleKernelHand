/** A small stand-in for the parts of `window.jupyterapp` the adapter uses. */
export interface FakeCell {
  id: string;
  type: string;
  source: string;
  outputs: any[];
  executionCount: number | null;
}

let nextId = 0;

export function fakeJupyter(sources: (string | [string, string])[]) {
  const make = (type: string, source: string): FakeCell => ({
    id: `id${nextId++}`,
    type,
    source,
    outputs: [],
    executionCount: null,
  });
  const cells = sources.map((s) => (Array.isArray(s) ? make(s[0], s[1]) : make('code', s)));
  const widget = (c: FakeCell) => ({
    model: {
      id: c.id,
      type: c.type,
      get executionCount() {
        return c.executionCount;
      },
      sharedModel: {
        getSource: () => c.source,
        setSource: (s: string) => void (c.source = s),
        getOutputs: () => c.outputs,
      },
    },
  });
  const kernel: any = {
    status: 'idle',
    connectionStatus: 'connected',
    interrupt: async () => {},
    restart: async () => {},
  };
  /** Decides what running a cell does; resolves false on an error, like Kaggle. */
  const behaviour = { run: async (_c: FakeCell): Promise<boolean> => true };
  const session: { kernel: any } | null = { kernel };
  const panel = {
    sessionContext: { session: session as { kernel: any } | null },
    content: {} as any,
  };
  const content = {
    activeCellIndex: 0,
    deselectAll() {},
    get widgets() {
      return cells.map(widget);
    },
    model: {
      sharedModel: {
        getMetadata: (key?: string) => {
          const all: any = { kaggle: { accelerator: 'none' } };
          return key ? all[key] : all;
        },
        insertCell: (i: number, c: any) => void cells.splice(i, 0, make(c.cell_type, c.source)),
        deleteCell: (i: number) => void cells.splice(i, 1),
        moveCell: (from: number, to: number) => void cells.splice(to, 0, cells.splice(from, 1)[0]!),
      },
    },
  };
  panel.content = content;
  const jupyterapp = {
    commands: {
      execute: (id: string) => {
        if (id !== 'notebook:run-cell') throw new Error(id);
        return behaviour.run(cells[content.activeCellIndex]!);
      },
      hasCommand: () => true,
    },
    shell: { currentWidget: panel },
  };
  return { win: { jupyterapp } as any, cells, kernel, panel, content, behaviour };
}

export const text = (t: string) => ({ output_type: 'stream', name: 'stdout', text: t });
