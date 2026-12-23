import { copyFile, link, mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { KkhError } from '@kkh/protocol';

const FOLDERS = new Set(['node_modules', '__pycache__', 'venv', 'env', 'dataset-metadata.json']);
const SECRETS =
  /^(kaggle\.json|access_token|credentials?(\..*)?|secrets?(\..*)?|id_(rsa|dsa|ecdsa|ed25519).*|service[-_]?account.*\.json|.*\.(env|pem|key|ppk|p12|pfx|jks|keystore))$/i;

/** Hidden files and common credential files never leave the computer. */
export const isPrivateFile = (name: string) => name.startsWith('.') || SECRETS.test(name);

export interface FolderContent {
  files: { path: string; size: number }[];
  leftOut: string[];
}

const invalid = (message: string) =>
  new KkhError('INVALID_REQUEST', message, 'Correct the request and try again.');

/** Lists what would be uploaded. Hidden files, links and credentials never are. */
export async function listFolder(folder: string): Promise<FolderContent> {
  if (!isAbsolute(folder)) throw invalid('The folder must be an absolute path.');
  const files: FolderContent['files'] = [];
  const leftOut: string[] = [];
  const walk = async (inside: string): Promise<void> => {
    for (const e of await readdir(join(folder, inside), { withFileTypes: true })) {
      const path = inside ? `${inside}/${e.name}` : e.name;
      const skip = isPrivateFile(e.name) || FOLDERS.has(e.name);
      if (skip || !(e.isFile() || e.isDirectory())) {
        leftOut.push(e.isDirectory() ? `${path}/` : path);
      } else if (e.isDirectory()) await walk(path);
      else files.push({ path, size: (await stat(join(folder, path))).size });
    }
  };
  await walk('').catch((e) => {
    throw invalid(`The folder could not be read: ${e.code ?? e.message}.`);
  });
  if (files.length === 0) throw invalid('The folder has no files to upload.');
  if (files.length > 10_000)
    throw invalid('The folder has more than 10,000 files. Zip them first.');
  return { files, leftOut };
}

/** Builds a temporary folder with only the listed files, so the original is never changed. */
export async function withStaging<T>(
  folder: string,
  content: FolderContent,
  work: (staging: string) => Promise<T>,
): Promise<T> {
  const staging = await mkdtemp(join(tmpdir(), 'kkh-upload-'));
  try {
    for (const { path } of content.files) {
      const to = join(staging, path);
      await mkdir(dirname(to), { recursive: true });
      // A hard link costs no space. It fails across drives, so copy there.
      await link(join(folder, path), to).catch(() => copyFile(join(folder, path), to));
    }
    return await work(staging);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export function readableSize(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) {
    bytes /= 1024;
    i++;
  }
  return `${i === 0 ? bytes : bytes.toFixed(1)} ${units[i]}`;
}
