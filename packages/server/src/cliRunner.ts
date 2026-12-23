import { execFile } from 'node:child_process';
import { KkhError, cleanText } from '@kkh/protocol';

export type RunCli = (args: string[]) => Promise<string>;

/** Runs the official Kaggle CLI and returns what it printed. */
export const runKaggleCli: RunCli = (args) =>
  new Promise((resolve, reject) => {
    execFile(
      'kaggle',
      args,
      { timeout: 60 * 60_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        const output = cleanText(`${stdout}\n${stderr}`)
          .split('\n')
          .filter((l) => l.trim() && !/outdated `kaggle` version/.test(l))
          .join('\n');
        if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
          reject(
            new KkhError(
              'CLI_MISSING',
              'The official Kaggle CLI is not installed.',
              'Ask the user to run `pip install kaggle`, then try again.',
            ),
          );
        } else if (error) {
          reject(
            new KkhError(
              'KAGGLE_ERROR',
              `The Kaggle CLI failed: ${output.slice(-1500) || error.message}`,
              'Check the message. Look at the state on Kaggle before trying again.',
            ),
          );
        } else resolve(output);
      },
    );
  });
