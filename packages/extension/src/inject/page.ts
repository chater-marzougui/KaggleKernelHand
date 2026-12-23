import { createPageAdapter } from '../adapters/kagglePage';

const w = window as any;
w[Symbol.for('kkh.page')] ??= createPageAdapter(window);
