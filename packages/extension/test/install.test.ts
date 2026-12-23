import { expect, it } from 'vitest';
import { install } from '../src/inject/install';

const key = Symbol.for('kkh.test');

it('keeps the same adapter while the extension stays the same', () => {
  const win: any = {};
  let made = 0;
  const create = () => ({ n: ++made });
  install(win, 'kkh.test', 'build-1', create);
  install(win, 'kkh.test', 'build-1', create);
  expect(win[key].n).toBe(1);
});

it('replaces the adapter an older extension left in an open tab', () => {
  const win: any = {};
  const old = { old: true }; // versions before this check had no build mark
  win[key] = old;
  let given: unknown;
  install(win, 'kkh.test', 'build-2', (previous) => {
    given = previous;
    return { fresh: true };
  });
  expect(win[key].fresh).toBe(true);
  expect(given).toBe(old);
});
