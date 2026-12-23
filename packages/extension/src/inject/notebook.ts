import { createNotebookAdapter } from '../adapters/notebookFrame';

const w = window as any;
w[Symbol.for('kkh.notebook')] ??= createNotebookAdapter(window);
