import { readFile, stat, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { KkhError, type Question } from '@kkh/protocol';
import { requireApproval } from './approver';
import type { BrowserLink } from './browserLink';
import type { RunCli } from './cliRunner';
import type { Official } from './official';
import { notebookName } from './officialTools';
import { reply } from './results';
import { isPrivateFile, listFolder, readableSize, withStaging, type FolderContent } from './upload';

const invalid = (message: string, next = 'Correct the request and try again.') =>
  new KkhError('INVALID_REQUEST', message, next);
const folder = z.string().describe('Absolute path of a local folder');

const KINDS = {
  dataset: { path: 'datasets', label: 'Dataset', name: /^[\w-]+\/[\w-]+$/ },
  competition: { path: 'competitions', label: 'Competition', name: /^[\w-]+$/ },
  notebook: { path: 'code', label: 'Notebook Output', name: /^[\w-]+\/[\w-]+$/ },
};

function describeFiles({ files, leftOut }: FolderContent): Question['facts'] {
  const some = (all: string[], n: number) =>
    all.slice(0, n).join('\n') + (all.length > n ? `\nand ${all.length - n} more` : '');
  return [
    {
      label: 'Files',
      value: some(
        files.map((f) => `${f.path} (${readableSize(f.size)})`),
        20,
      ),
    },
    ...(leftOut.length > 0 ? [{ label: 'Left out', value: some(leftOut, 10) }] : []),
  ];
}
const countFiles = (c: FolderContent) => `${c.files.length} file${c.files.length === 1 ? '' : 's'}`;
const summary = (c: FolderContent) =>
  `${countFiles(c)} (${readableSize(c.files.reduce((n, f) => n + f.size, 0))})`;

export function registerDataTools(
  server: McpServer,
  link: BrowserLink,
  official: Official,
  runCli: RunCli,
) {
  /** The CLI can print a failure and still report success, so look for the good news. */
  const cli = async (args: string[], success: RegExp): Promise<void> => {
    const output = await runCli(args);
    if (!success.test(output)) {
      throw new KkhError(
        'KAGGLE_ERROR',
        output.slice(-1500) || 'The Kaggle CLI did not confirm it worked.',
        'Look at the state on Kaggle before trying again.',
      );
    }
  };
  const live = async (method: 'environment' | 'inputs', params: Record<string, unknown>) => {
    await link.waitForExtension(35_000);
    return { via: 'live', ...((await link.request(method, params, 200_000)) as object) };
  };
  const username = async () => {
    const name = /username: ([\w-]+)/.exec(await runCli(['config', 'view']))?.[1];
    if (name && name !== 'None') return name;
    throw new KkhError(
      'KAGGLE_AUTH',
      'The Kaggle CLI is not signed in.',
      'Ask the user to run `kaggle auth login`.',
    );
  };
  const exists = (dataset: string) => {
    const [ownerSlug, datasetSlug] = dataset.split('/');
    return official.call('get_dataset_info', { ownerSlug, datasetSlug }).then(
      () => true,
      (e) => {
        if (/was denied|not found/i.test(e.message)) return false;
        throw e;
      },
    );
  };

  server.registerTool(
    'environment_set',
    {
      description:
        "Change the accelerator or internet access of a notebook open in Chrome. The session must be off. Turning on a GPU, TPU or internet needs the user's approval. Internet also needs a phone-verified account.",
      inputSchema: z.object({
        notebook: notebookName,
        accelerator: z.enum(['none', 'gpu_t4x2', 'tpu_v5e8']).optional(),
        internet: z.boolean().optional(),
      }),
    },
    ({ notebook, ...change }) =>
      reply(async () => {
        if (Object.values(change).every((v) => v === undefined)) {
          throw invalid('Say what to change: accelerator, internet, or both.');
        }
        return live('environment', { ref: notebook, ...change });
      }),
  );

  server.registerTool(
    'notebook_inputs',
    {
      description:
        'List, attach or detach the data of a notebook open in Chrome: datasets, competitions, or the output of another notebook. Attached files appear under /kaggle/input, even in a running session.',
      inputSchema: z.object({
        notebook: notebookName,
        action: z.enum(['list', 'attach', 'detach']),
        kind: z.enum(['dataset', 'competition', 'notebook']).optional().describe('For attach'),
        name: z
          .string()
          .optional()
          .describe(
            'For attach: owner/name, or the competition name. For detach: the title from "list".',
          ),
      }),
    },
    ({ notebook, action, kind, name }) =>
      reply(async () => {
        if (action === 'list') return live('inputs', { ref: notebook, action });
        if (!name) throw invalid('Give the name.');
        if (action === 'detach') return live('inputs', { ref: notebook, action, title: name });
        if (!kind || !KINDS[kind].name.test(name)) {
          throw invalid('To attach, give the kind, and a name such as owner/name.');
        }
        const { path, label } = KINDS[kind];
        const url = `https://www.kaggle.com/${path}/${name}`;
        return live('inputs', { ref: notebook, action, url, label });
      }),
  );

  server.registerTool(
    'dataset_create',
    {
      description:
        "Create a new private Kaggle dataset from a local folder. Needs the user's approval, because it uploads their files. Hidden files, credentials and dependency folders are left out.",
      inputSchema: z.object({ folder, title: z.string().min(6).max(50) }),
    },
    ({ folder, title }, context) =>
      reply(async () => {
        const content = await listFolder(folder);
        const slug = title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '');
        if (slug.length < 3) throw invalid('The title needs more letters or digits.');
        const dataset = `${await username()}/${slug}`;
        if (await exists(dataset)) {
          throw invalid(
            `The dataset "${dataset}" already exists.`,
            'Choose another title, or use dataset_update.',
          );
        }
        await requireApproval(link, context, {
          title: `Upload ${summary(content)} as a new private dataset?`,
          action: `Upload ${countFiles(content)}`,
          facts: [
            { label: 'Dataset', value: dataset },
            { label: 'Folder', value: folder },
            ...describeFiles(content),
          ],
        });
        await withStaging(folder, content, async (staging) => {
          await writeFile(
            join(staging, 'dataset-metadata.json'),
            JSON.stringify({ title, id: dataset, licenses: [{ name: 'other' }] }),
          );
          await cli(
            ['datasets', 'create', '-p', staging, '-r', 'zip', '-t', '-q'],
            /is being created|successfully/i,
          );
        });
        return {
          via: 'cli',
          dataset,
          url: `https://www.kaggle.com/datasets/${dataset}`,
          private: true,
          files: content.files.length,
          left_out: content.leftOut,
          hint: 'Kaggle needs a moment to process it. Check with kaggle_call_tool get_dataset_status before attaching it.',
        };
      }),
  );

  server.registerTool(
    'dataset_update',
    {
      description:
        "Upload a new version of one of the user's datasets from a local folder. The new version holds only the files in that folder. Needs the user's approval.",
      inputSchema: z.object({
        dataset: z.string().regex(/^[\w-]+\/[\w-]+$/, 'Use the form owner/name'),
        folder,
        notes: z.string().min(1).max(500).describe('What changed'),
      }),
    },
    ({ dataset, folder, notes }, context) =>
      reply(async () => {
        const content = await listFolder(folder);
        if (dataset.split('/')[0] !== (await username())) {
          throw invalid(`"${dataset}" does not belong to this account.`);
        }
        if (!(await exists(dataset))) {
          throw invalid(`The dataset "${dataset}" does not exist.`, 'Use dataset_create.');
        }
        await requireApproval(link, context, {
          title: `Upload ${summary(content)} as a new version of ${dataset}?`,
          action: `Upload ${countFiles(content)}`,
          warning: 'The new version will have only these files. Older versions stay on Kaggle.',
          facts: [
            { label: 'Folder', value: folder },
            { label: 'Notes', value: notes },
            ...describeFiles(content),
          ],
        });
        await withStaging(folder, content, async (staging) => {
          // Start from the current details, so the description is not lost.
          const details = join(staging, 'dataset-metadata.json');
          await runCli(['datasets', 'metadata', dataset, '-p', staging]);
          const saved = JSON.parse(await readFile(details, 'utf8'));
          const { title, subtitle, description, licenses, keywords } = saved.info ?? saved;
          await writeFile(
            details,
            JSON.stringify({
              id: dataset,
              title,
              ...(subtitle && { subtitle }),
              ...(description && { description }),
              ...(licenses && { licenses }),
              ...(keywords?.length && { keywords }),
            }),
          );
          await cli(
            ['datasets', 'version', '-p', staging, '-m', notes, '-r', 'zip', '-t', '-q'],
            /is being created|successfully/i,
          );
        });
        return {
          via: 'cli',
          dataset,
          files: content.files.length,
          left_out: content.leftOut,
          hint: 'Kaggle needs a moment to process it. Check with kaggle_call_tool get_dataset_status.',
        };
      }),
  );

  server.registerTool(
    'competition_submit',
    {
      description:
        "Submit to a Kaggle competition: either a local file, or an output file of a finished notebook version. Always needs the user's approval, and uses one of their daily submissions.",
      inputSchema: z.object({
        competition: z.string().regex(/^[\w-]+$/, 'Use the name from the competition address'),
        message: z.string().min(1).max(500).describe('Description shown with the submission'),
        file: z.string().optional().describe('Absolute path of a local file'),
        notebook: notebookName.optional(),
        version: z.number().int().min(1).optional().describe('Notebook version'),
        output_file: z.string().default('submission.csv').describe('Output file of the notebook'),
      }),
    },
    ({ competition, message, file, notebook, version, output_file }, context) =>
      reply(async () => {
        if (Boolean(file) === Boolean(notebook) || (notebook && !version)) {
          throw invalid('Give either a file, or a notebook with its version.');
        }
        let what: Question['facts'][number];
        if (file) {
          const info = isAbsolute(file) ? await stat(file).catch(() => null) : null;
          if (!info?.isFile()) throw invalid(`"${file}" is not a file. Use an absolute path.`);
          if (isPrivateFile(basename(file))) {
            throw invalid(`"${basename(file)}" looks like a hidden or credential file.`);
          }
          what = { label: 'File', value: `${file} (${readableSize(info.size)})` };
        } else {
          what = {
            label: 'Notebook',
            value: `${notebook}, version ${version}, file ${output_file}`,
          };
        }

        const info = await official.call('get_competition', { competitionName: competition });
        if (info.user_has_entered === false) {
          throw new KkhError(
            'USER_ACTION_NEEDED',
            'The user has not joined this competition.',
            `Ask the user to join it and accept its rules at https://www.kaggle.com/competitions/${competition}`,
          );
        }
        let left = 'Unknown';
        const limit = info.max_daily_submissions;
        if (limit) {
          const day = new Date().toISOString().slice(0, 10);
          const r = await official.call('search_competition_submissions', {
            competitionName: competition,
            sortBy: 'Date',
            group: 'All',
            pageSize: 100,
          });
          const used = (r.submissions ?? []).filter((s: any) =>
            String(s.date).startsWith(day),
          ).length;
          if (used >= limit) {
            throw invalid('No submissions left today.', 'Try again after midnight UTC.');
          }
          left = `${limit - used} of ${limit}, before this one`;
        }
        await requireApproval(link, context, {
          title: `Submit to ${info.title ?? competition}?`,
          action: 'Submit',
          tone: 'danger',
          facts: [what, { label: 'Message', value: message }, { label: 'Left today', value: left }],
          warning: 'A submission counts on your record and cannot be taken back.',
        });
        await cli(
          [
            ...['competitions', 'submit', competition, '-f', file ?? output_file],
            ...(notebook ? ['-k', notebook, '-v', String(version)] : []),
            ...['-m', message, '-q'],
          ],
          /successfully submitted/i,
        );
        return {
          via: 'cli',
          submitted: true,
          hint: 'Scoring takes a moment. See the score with kaggle_call_tool search_competition_submissions.',
        };
      }),
  );
}
