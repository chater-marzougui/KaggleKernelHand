const vm = require('vm'),
  fs = require('fs');
const src = fs.readFileSync(process.argv[2], 'utf8');
const nonce = src.match(/NONCE = '([^']+)/)[1];
let h;
const mk = (s) => ({
  model: {
    id: s,
    type: 'code',
    executionCount: 1,
    sharedModel: {
      s,
      getSource() {
        return this.s;
      },
      setSource(x) {
        this.s = x;
      },
      getOutputs() {
        return [
          { output_type: 'stream', text: 't https://x/k/1/eyJhbGciOi.abc.def/proxy?token=zz' },
        ];
      },
    },
  },
});
const k = {
  name: 'python3',
  status: 'idle',
  connectionStatus: 'connected',
  serverSettings: { baseUrl: 'https://h/k/123/eyJhbGciOi.abc.def/proxy/', token: 'SECRET' },
  requestExecute() {
    const f = {};
    f.done = new Promise((r) =>
      setTimeout(() => {
        f.onIOPub({ header: { msg_type: 'stream' }, content: { name: 'stdout', text: '2' } });
        r({ content: { status: 'ok' } });
      }, 5),
    );
    return f;
  },
};
const w = {
  addEventListener: (t, f) => (h = f),
  performance,
  jupyterapp: {
    name: 'JL',
    version: '4',
    commands: { listCommands: () => ['notebook:run-cell'], execute: async () => 1 },
    shell: {
      currentWidget: {
        content: { widgets: [mk('a')], model: {} },
        sessionContext: { session: { kernel: k } },
      },
    },
  },
};
w.window = w;
vm.runInNewContext(src, w);
const ask = (op, args, o = {}) =>
  new Promise((r) => {
    const t = setTimeout(() => r('IGNORED'), 60);
    h({
      origin: 'https://www.kaggle.com',
      data: { kh: nonce, id: 1, op, args },
      source: {
        postMessage: (m) => {
          clearTimeout(t);
          r(m);
        },
      },
      ...o,
    });
  });
(async () => {
  for (const [o, a] of [
    ['ping'],
    ['commands', {}],
    ['cells'],
    ['setSource', { index: 0, source: 'b' }],
    ['session'],
    ['kernelExec', { code: '1' }],
    ['inspect', { path: 'jupyterapp.shell' }],
    ['call', { path: 'jupyterapp.commands.listCommands' }],
  ])
    console.log(o, JSON.stringify(await ask(o, a)));
  console.log('evil origin:', await ask('ping', {}, { origin: 'https://evil.com' }));
  const all = JSON.stringify([await ask('cells'), await ask('session')]);
  console.log('leaks:', /eyJ|SECRET|zz/.test(all));
})();
