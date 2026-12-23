import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { KkhError, cleanText, scrub, shorten, type SaveState } from '@kkh/protocol';
import { requireApproval } from './approver';
import type { BrowserLink } from './browserLink';
import { lintCells } from './lint';
import type { Official } from './official';
import { UNTRUSTED, reply } from './results';

export const notebookName = z
  .string()
  .regex(/^[\w-]+\/[\w-]+$/, 'Use the form owner/notebook-name')
  .describe('Notebook name as owner/notebook-name, from its address after /code/');

const READ = { readOnlyHint: true, openWorldHint: true };
const via = 'official';
const LOG_LIMIT = 6000;

/** Reviewed by hand. Anything not listed needs approval. */
const READ_ONLY = new Set(
  `get_accelerator_quota get_benchmark_arena_settings get_benchmark_leaderboard get_competition
  get_competition_data_files_summary get_competition_leaderboard get_competition_submission
  get_dataset_files_summary get_dataset_info get_dataset_metadata get_dataset_status
  get_episode_agent_logs get_episode_replay get_forum get_forum_topic get_hackathon_overview
  get_hackathon_write_up get_model get_model_variation get_notebook_info
  get_notebook_session_status get_resolved_writeup_links get_user_profile get_writeup
  get_writeup_by_slug get_writeup_by_topic list_benchmark_arena_combinations
  list_competition_data_files list_competition_data_tree_files list_competition_pages
  list_competition_topics list_dataset_files list_dataset_tree_files list_forum_topics
  list_forums list_hackathon_tracks list_hackathon_write_ups list_model_variation_version_files
  list_model_variation_versions list_model_variations list_models list_notebook_files
  list_notebook_session_output list_submission_episodes list_team_public_submissions
  list_topic_messages search_competition_submissions search_competitions search_content
  search_datasets search_notebooks`.split(/\s+/),
);

const ACCELERATORS = {
  none: { enableGpu: false, enableTpu: false, machineShape: 'None' },
  gpu_t4x2: { enableGpu: true, enableTpu: false, machineShape: 'NvidiaTeslaT4' },
  tpu_v5e8: { enableGpu: false, enableTpu: true, machineShape: 'TpuV5E8' },
};

const joinSource = (s: unknown): string => (Array.isArray(s) ? s.join('') : String(s ?? ''));
const target = (notebook: string) => {
  const [userName, kernelSlug] = notebook.split('/');
  return { userName, kernelSlug };
};

/** The notebook's current draft, as saved on Kaggle. */
export async function readDraft(official: Official, notebook: string) {
  const info = await official.call('get_notebook_info', target(notebook));
  const source: string = info.blob?.source ?? '';
  let content: any;
  try {
    content = JSON.parse(source);
  } catch {
    throw new KkhError('KAGGLE_ERROR', 'This is a script, not a notebook.', 'Choose a notebook.');
  }
  const cells = (content.cells ?? []).map((c: any, i: number) => ({
    number: i + 1,
    type: c.cell_type as string,
    source: joinSource(c.source),
  }));
  return { metadata: info.metadata ?? {}, source, content, cells };
}

function readableLog(raw: unknown): string {
  let text = typeof raw === 'string' ? raw : '';
  try {
    text = (JSON.parse(text) as { data?: string }[]).map((p) => p.data ?? '').join('');
  } catch {
    // Older runs have a plain text log.
  }
  const lines = cleanText(text)
    .split('\n')
    .filter((l) => !/^0\.00s - /.test(l));
  return lines.join('\n');
}

function fields(tool: { inputSchema?: any }): Record<string, unknown> {
  const all = tool.inputSchema?.properties?.request?.properties ?? {};
  return Object.fromEntries(
    Object.entries<any>(all)
      // Kaggle lists each field several times: xNullable, hasX and xSetter repeat x.
      .filter(([k]) => !/(Nullable|Setter)$/.test(k) && !/^has[A-Z]/.test(k))
      .map(([k, v]) => [
        k,
        v.enum ??
          [v.type]
            .flat()
            .filter((t) => t !== 'null')
            .join(' or '),
      ]),
  );
}

export function registerOfficialTools(server: McpServer, link: BrowserLink, official: Official) {
  /** Notebooks this agent created, or was allowed to run, since it started. */
  const runnable = new Set<string>();

  server.registerTool(
    'notebook_list',
    {
      description: "List the user's own Kaggle notebooks, optionally filtered by a search term.",
      inputSchema: z.object({
        search: z.string().optional(),
        page: z.number().int().min(1).default(1),
      }),
      annotations: READ,
    },
    ({ search, page }) =>
      reply(async () => {
        const r = await official.call('search_notebooks', {
          group: 'Profile',
          pageSize: 50,
          page,
          ...(search && { search }),
        });
        return {
          via,
          notebooks: (r.kernels ?? []).map((k: any) => ({
            notebook: k.ref,
            title: k.title,
            last_run: k.last_run_time,
          })),
        };
      }),
  );

  server.registerTool(
    'notebook_create',
    {
      description:
        'Create a new private notebook with the given cells, without running it. Fails if the title is already taken.',
      inputSchema: z.object({
        title: z.string().min(5).max(50),
        cells: z
          .array(z.object({ type: z.enum(['code', 'markdown']), source: z.string() }))
          .min(1)
          .max(200),
        internet: z
          .boolean()
          .default(false)
          .describe("Needs the user's approval and a phone-verified Kaggle account"),
        // Short enough lists to show in full when asking the user.
        datasets: z
          .array(z.string().max(90))
          .max(20)
          .default([])
          .describe('Datasets to attach, as owner/name'),
        competitions: z
          .array(z.string().max(90))
          .max(20)
          .default([])
          .describe('Competitions to attach'),
      }),
    },
    ({ title, cells, internet, datasets, competitions }, context) =>
      reply(async () => {
        if (internet) {
          await requireApproval(link, context, {
            title: 'Create a notebook with internet access?',
            action: 'Create',
            facts: [
              { label: 'Title', value: title },
              { label: 'Datasets', value: datasets.join('\n') || 'None' },
              { label: 'Competitions', value: competitions.join('\n') || 'None' },
            ],
            warning: 'With internet, its code can send the data attached to it anywhere.',
          });
        }
        const text = JSON.stringify({
          metadata: {
            kernelspec: { language: 'python', display_name: 'Python 3', name: 'python3' },
            kaggle: { accelerator: 'none', isGpuEnabled: false, isInternetEnabled: internet },
          },
          nbformat: 4,
          nbformat_minor: 4,
          cells: cells.map((c) => ({
            cell_type: c.type,
            source: c.source,
            metadata: {},
            ...(c.type === 'code' && { outputs: [], execution_count: null }),
          })),
        });
        // No slug on purpose: with one, Kaggle would add to an existing notebook.
        const r = await official.call('save_notebook', {
          newTitle: title,
          text,
          language: 'python',
          kernelType: 'notebook',
          isPrivate: true,
          enableInternet: internet,
          enableGpu: false,
          enableTpu: false,
          datasetDataSources: datasets,
          competitionDataSources: competitions,
          kernelExecutionType: 'QuickSave',
        });
        if (r.error) throw new KkhError('KAGGLE_ERROR', String(r.error), 'Correct it and retry.');
        const rejected = [
          ...(r.invalid_dataset_sources ?? []),
          ...(r.invalid_competition_sources ?? []),
        ];
        const notebook = String(r.ref).replace(/^\/code\//, '');
        runnable.add(notebook);
        return {
          via,
          notebook,
          url: r.url,
          private: true,
          ...(rejected.length > 0 && { not_attached: rejected }),
        };
      }),
  );

  server.registerTool(
    'notebook_run_all',
    {
      description:
        "Save a new version of a notebook and run all of it on Kaggle's machines. Works with Chrome closed. Returns at once: follow it with run_status. Uses the last saved draft and keeps the notebook's settings. A GPU or TPU, or a notebook the user has not allowed yet, needs their approval. For quick checks, cell_run in a live session is faster.",
      inputSchema: z.object({
        notebook: notebookName,
        accelerator: z
          .enum(['none', 'gpu_t4x2', 'tpu_v5e8'])
          .optional()
          .describe('Leave out to keep the current setting'),
        timeout_minutes: z.number().int().min(1).max(720).optional(),
      }),
    },
    ({ notebook, accelerator, timeout_minutes }, context) =>
      reply(async () => {
        if (link.connected && (await checkOpen(link, notebook))) runnable.add(notebook);
        const { metadata: m, source, content, cells } = await readDraft(official, notebook);

        const sources = {
          datasetDataSources: m.dataset_data_sources ?? [],
          competitionDataSources: m.competition_data_sources ?? [],
          kernelDataSources: m.kernel_data_sources ?? [],
          modelDataSources: m.model_data_sources ?? [],
        };
        const attached = content.metadata?.kaggle?.dataSources?.length ?? 0;
        if (Object.values(sources).flat().length < attached || typeof m.is_private !== 'boolean') {
          throw new KkhError(
            'KAGGLE_ERROR',
            "The notebook's attached data or privacy could not be read in full. Kaggle drops settings that are not sent back, so nothing was run.",
            'Ask the user to press Save Version on the Kaggle page instead.',
          );
        }

        const machine = accelerator
          ? ACCELERATORS[accelerator]
          : {
              enableGpu: m.enable_gpu === true,
              enableTpu: m.enable_tpu === true,
              machineShape: m.machine_shape ?? 'None',
            };
        const accelerated =
          machine.enableGpu || machine.enableTpu || machine.machineShape !== 'None';
        if (accelerated || !runnable.has(notebook)) {
          await requireApproval(link, context, {
            title: accelerated ? 'Run this notebook on a GPU or TPU?' : 'Run this whole notebook?',
            action: 'Run it',
            facts: [
              { label: 'Notebook', value: notebook },
              { label: 'Machine', value: accelerated ? machine.machineShape : 'CPU' },
              { label: 'Internet', value: m.enable_internet === true ? 'On' : 'Off' },
              {
                label: 'Time limit',
                value: timeout_minutes ? `${timeout_minutes} minutes` : 'None set, up to 12 hours',
              },
            ],
            warning: accelerated
              ? 'This uses your weekly quota, and cannot be cancelled from here.'
              : 'It saves a new version and runs all its code. Later CPU runs will not ask again until the agent restarts.',
          });
          runnable.add(notebook);
        }

        const lint = await lintCells(cells);
        const r = await official.call('save_notebook', {
          slug: notebook,
          text: source,
          language: m.language ?? 'python',
          kernelType: 'notebook',
          isPrivate: m.is_private,
          enableInternet: m.enable_internet === true,
          ...machine,
          ...sources,
          categoryIds: m.category_ids ?? [],
          dockerImagePinningType: 'original',
          kernelExecutionType: 'SaveAndRunAll',
          ...(timeout_minutes && { sessionTimeoutSeconds: timeout_minutes * 60 }),
        });
        if (r.error) throw new KkhError('KAGGLE_ERROR', String(r.error), 'Correct it and retry.');
        return {
          via,
          notebook,
          version: r.version_number,
          accelerator: machine.machineShape,
          lint,
        };
      }),
  );

  const output = (notebook: string) =>
    official.call('list_notebook_session_output', { ...target(notebook), pageSize: 200 });

  server.registerTool(
    'run_status',
    {
      description:
        "Get the state, log and output file names of a notebook's latest full run. A run usually takes at least 30 seconds to start.",
      inputSchema: z.object({ notebook: notebookName }),
      annotations: READ,
    },
    ({ notebook }) =>
      reply(async () => {
        const s = await official
          .call('get_notebook_session_status', target(notebook))
          .catch((e) => {
            if (/No runs found/.test(e.message)) return { status: 'never_run' };
            throw e;
          });
        // Kaggle leaves the status out when it is "queued", its first value.
        const state = String(s.status ?? 'queued').toLowerCase();
        const base = {
          via,
          notebook,
          state,
          ...(s.failure_message && { problem: s.failure_message }),
        };
        if (state === 'never_run') return base;
        if (state === 'queued') {
          return {
            ...base,
            hint: 'Waiting for a machine. A GPU or TPU can take many minutes. Check again in a minute or more. Kaggle also shows this for a version that was only saved.',
          };
        }
        const o = await output(notebook);
        const log = readableLog(o.log);
        return {
          ...base,
          log: shorten(log, LOG_LIMIT, 'the middle is left out'),
          files: (o.files ?? []).map((f: any) => f.file_name),
          ...(o.next_page_token && { more_files: true }),
          note: UNTRUSTED,
        };
      }),
  );

  server.registerTool(
    'run_download',
    {
      description:
        "Download output files of a notebook's latest full run into a local folder. Needs the user's approval, and never replaces existing files.",
      inputSchema: z.object({
        notebook: notebookName,
        folder: z.string().describe('Absolute path of a local folder'),
        files: z.array(z.string()).min(1).max(50).describe('File names from run_status'),
      }),
    },
    ({ notebook, folder, files }, context) =>
      reply(async () => {
        const bad = (message: string) =>
          new KkhError('INVALID_REQUEST', message, 'Correct the request and try again.');
        if (!isAbsolute(folder)) throw bad('The folder must be an absolute path.');
        const listed: { file_name: string; url: string }[] = (await output(notebook)).files ?? [];
        const jobs = files.map((name) => {
          const file = listed.find((f) => f.file_name === name);
          if (!file) throw bad(`The run has no file "${name}".`);
          const path = resolve(folder, name);
          const inside = relative(resolve(folder), path);
          if (inside.startsWith('..') || isAbsolute(inside)) {
            throw bad(`"${name}" would be saved outside the folder.`);
          }
          return { url: file.url, path };
        });
        await requireApproval(link, context, {
          title: `Save ${files.length} file${files.length === 1 ? '' : 's'} to this computer?`,
          action: 'Save',
          facts: [
            { label: 'From', value: notebook },
            { label: 'Folder', value: folder },
            { label: 'Files', value: files.join('\n') },
          ],
        });
        const saved: string[] = [];
        for (const { url, path } of jobs) {
          const data = await official.download(url);
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, data, { flag: 'wx' }).catch((e) => {
            throw bad(
              e.code === 'EEXIST'
                ? `"${path}" already exists. Saved before it: ${saved.join(', ') || 'nothing'}.`
                : `"${path}" could not be written.`,
            );
          });
          saved.push(path);
        }
        return { via, saved };
      }),
  );

  server.registerTool(
    'kaggle_find_tool',
    {
      description:
        "Search Kaggle's own tools for anything the other tools do not cover: competitions, submissions, datasets, models, benchmarks and discussions. Shows each tool's fields for kaggle_call_tool.",
      inputSchema: z.object({
        query: z.string().describe('A few words, such as "submit competition"'),
      }),
      annotations: READ,
    },
    ({ query }) =>
      reply(async () => {
        const words = query.toLowerCase().split(/\W+/).filter(Boolean);
        const scored = (await official.tools())
          .filter((t) => t.name !== 'authorize')
          .map((t) => {
            const text = `${t.name} ${t.description}`.toLowerCase();
            const score = words.reduce(
              (n, w) => n + (t.name.includes(w) ? 2 : text.includes(w) ? 1 : 0),
              0,
            );
            return { t, score };
          })
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, 8);
        return {
          via,
          tools: scored.map(({ t }) => ({
            name: t.name,
            description: t.description,
            needs_approval: !READ_ONLY.has(t.name),
            fields: fields(t),
          })),
        };
      }),
  );

  server.registerTool(
    'kaggle_call_tool',
    {
      description:
        "Call one of Kaggle's own tools found with kaggle_find_tool. Tools that change something need the user's approval.",
      inputSchema: z.object({
        name: z.string(),
        request: z.record(z.string(), z.unknown()).default({}).describe('Fields for the tool'),
      }),
    },
    ({ name, request }, context) =>
      reply(async () => {
        if (name === 'authorize' || !(await official.tools()).some((t) => t.name === name)) {
          throw new KkhError(
            'INVALID_REQUEST',
            `Kaggle has no tool called "${name}".`,
            'Search with kaggle_find_tool.',
          );
        }
        if (!READ_ONLY.has(name)) {
          await requireApproval(link, context, {
            title: `Run the Kaggle tool "${name}"?`,
            action: 'Run it',
            facts: [
              {
                label: 'Request',
                value: shorten(JSON.stringify(request, null, 1), 1500, 'the middle is left out'),
              },
            ],
            warning: 'This can change things on your Kaggle account.',
          });
        }
        const text = scrub(JSON.stringify(await official.call(name, request)));
        if (text.length > 20_000) {
          return {
            via,
            result_text: text.slice(0, 20_000),
            truncated: `Showing 20000 of ${text.length} characters. Ask for fewer items or a page.`,
            note: UNTRUSTED,
          };
        }
        return { via, result: JSON.parse(text), note: UNTRUSTED };
      }),
  );
}

/** Refuses while live edits are unsaved. Returns whether agents may use the notebook. */
async function checkOpen(link: BrowserLink, notebook: string): Promise<boolean> {
  const status: any = await link.request('status', { waitForSave: true }, 60_000);
  const open = status.notebooks?.find((n: any) => n.ref === notebook);
  const saves: SaveState | undefined = open?.saves;
  if (saves && (saves.pending > 0 || saves.unknown > 0)) {
    throw new KkhError(
      'SAVE_PENDING',
      'The notebook has live edits that Kaggle has not saved, so a run would use old code.',
      'Ask the user to click the notebook tab, then check kkh_status with wait_for_save.',
    );
  }
  return open?.allowed === true;
}
