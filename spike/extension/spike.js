/* THROWAWAY feasibility spike. Answers fixed commands from the kaggle.com page around this iframe. */
(() => {
  const NONCE = 'f690311a-32a3-4859-ba40-ccd765de7b60';
  const PAGE = 'https://www.kaggle.com';
  if (window.__kernelhandSpike) return;
  window.__kernelhandSpike = true;

  // Never let session credentials out of this frame.
  const redact = (s) =>
    s
      .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]*/g, '<jwt>')
      .replace(/\/k\/[^\s"']*?\/proxy/g, '/k/<redacted>/proxy')
      .replace(/([?&](?:token|session_id)=)[^&\s"']+/gi, '$1<redacted>');
  const clean = (v, depth = 6) => {
    if (typeof v === 'string') return redact(v).slice(0, 4000);
    if (v === null || ['number', 'boolean', 'undefined'].includes(typeof v)) return v;
    if (typeof v === 'function') return '[function]';
    if (depth <= 0) return '[…]';
    if (Array.isArray(v)) return v.slice(0, 300).map((x) => clean(x, depth - 1));
    if (!v.constructor || v.constructor.name === 'Object')
      return Object.fromEntries(
        Object.entries(v).map(([k, x]) => [
          k,
          /token|secret|password|cookie/i.test(k) ? '<redacted>' : clean(x, depth - 1),
        ]),
      );
    return `[${v.constructor?.name ?? 'object'}]`;
  };

  const app = () => window.jupyterapp;
  const panel = () => app().shell.currentWidget;
  const nb = () => panel().content;
  const shared = () => nb().model.sharedModel;
  const kernel = () => panel().sessionContext?.session?.kernel ?? null;
  const at = (path) =>
    path
      .split('.')
      .filter(Boolean)
      .reduce((o, k) => o?.[k], window);

  const cellInfo = (w, index) => {
    const m = w.model;
    const outputs =
      m.type === 'code' ? (m.sharedModel.getOutputs?.() ?? m.outputs?.toJSON?.() ?? []) : undefined;
    return {
      index,
      id: m.id,
      type: m.type,
      source: m.sharedModel.getSource(),
      executionCount: m.executionCount,
      outputs,
    };
  };

  const ops = {
    ping: () => ({
      app: !!app(),
      name: app()?.name,
      version: app()?.version,
      commands: app()?.commands?.listCommands().length,
      cells: nb()?.widgets?.length,
      readOnly: nb()?.model?.readOnly,
    }),
    commands: ({ filter = '' }) =>
      app()
        .commands.listCommands()
        .filter((c) => c.includes(filter)),
    command: async ({ id, args }) => (await app().commands.execute(id, args)) ?? null,
    cells: () => nb().widgets.map(cellInfo),
    setSource: ({ index, source }) => {
      nb().widgets[index].model.sharedModel.setSource(source);
      return cellInfo(nb().widgets[index], index);
    },
    insert: ({ index, type = 'code', source = '' }) => {
      shared().insertCell(index, { cell_type: type, source, metadata: {} });
      return nb().widgets.length;
    },
    remove: ({ index }) => {
      shared().deleteCell(index);
      return nb().widgets.length;
    },
    move: ({ from, to }) => {
      shared().moveCell(from, to);
      return nb().widgets.map((w) => w.model.id);
    },
    activate: ({ index }) => {
      nb().activeCellIndex = index;
      return nb().activeCellIndex;
    },
    session: () => {
      const k = kernel();
      const c = panel().sessionContext;
      return {
        hasSessionContext: !!c,
        ready: c?.isReady,
        kernel: k && {
          name: k.name,
          status: k.status,
          connection: k.connectionStatus,
          hasRequestExecute: typeof k.requestExecute,
        },
        serverUrl:
          k?.serverSettings?.baseUrl ?? app().serviceManager?.serverSettings?.baseUrl ?? null,
        dirty: panel().context?.model?.dirty,
        path: panel().context?.path,
      };
    },
    // Runs code straight on the kernel, without touching any cell.
    kernelExec: async ({ code }) => {
      const k = kernel();
      if (!k) throw new Error('no kernel');
      const future = k.requestExecute({ code, stop_on_error: true });
      const outputs = [];
      future.onIOPub = (m) => {
        if (['stream', 'execute_result', 'display_data', 'error'].includes(m.header.msg_type))
          outputs.push({ type: m.header.msg_type, ...m.content });
      };
      const reply = await future.done;
      return { status: reply.content.status, outputs };
    },
    interrupt: async () => (await kernel().interrupt()) ?? 'ok',
    restart: async () => (await kernel().restart()) ?? 'ok',
    save: async () => (await panel().context.save()) ?? 'ok',
    inspect: ({ path }) => {
      const o = at(path);
      if (o === null || typeof o !== 'object') return clean(o);
      const names = new Set();
      for (let p = o; p && p !== Object.prototype; p = Object.getPrototypeOf(p))
        Object.getOwnPropertyNames(p).forEach((n) => names.add(n));
      return [...names].slice(0, 300);
    },
    call: async ({ path, args = [] }) => {
      const i = path.lastIndexOf('.');
      const owner = i < 0 ? window : at(path.slice(0, i));
      return (await owner[path.slice(i + 1)](...args)) ?? null;
    },
  };

  window.addEventListener('message', async (event) => {
    const d = event.data;
    if (event.origin !== PAGE || d?.kh !== NONCE || !Object.hasOwn(ops, d.op)) return;
    const reply = { khReply: d.id };
    const started = performance.now();
    try {
      reply.result = clean(await ops[d.op](d.args ?? {}));
    } catch (e) {
      reply.error = redact(String(e?.stack ?? e)).slice(0, 900);
    }
    reply.ms = Math.round(performance.now() - started);
    event.source.postMessage(reply, PAGE);
  });
})();
