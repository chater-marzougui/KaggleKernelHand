# Feasibility findings (2026-12-23)

Tested on a live, private Kaggle notebook with a throwaway test extension, one CPU
session, no GPU time. Verdict: the hybrid design (official MCP/CLI plus a
Chrome extension for the live editor) is feasible.

## Works

| Capability                               | How                                                               | Observed                                                     |
| ---------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------ |
| Read, insert, edit, move, delete cells   | `jupyterapp` notebook `sharedModel` (MAIN world, notebook iframe) | under 10 ms each                                             |
| Start session                            | click "Start session" in the kaggle.com page                      | kernel idle after 25 s                                       |
| Run a cell, read text/image/error output | `notebook:run-cell`, then `getOutputs()`                          | about 0.4-0.7 s for small cells                              |
| Read output while a cell is running      | `getOutputs()` during the run                                     | yes                                                          |
| Run code without a cell                  | `kernel.requestExecute`                                           | about 0.1 s                                                  |
| Interrupt / restart kernel               | `kernel.interrupt()` / `kernel.restart()`                         | 0.1 s / 2.3 s; state survives interrupt, not restart         |
| Stop session                             | click "Stop session"                                              | no dialog                                                    |
| Change accelerator, toggle internet      | Session options panel, session off                                | works; choosing a GPU opens a dialog showing remaining quota |

`run-cell` resolves to `false` when the cell raises or is interrupted.

## Must handle

1. **Jupyter's save does not save to Kaggle.** `docmanager:save` and
   `context.save()` clear Jupyter's dirty flag but send nothing. Kaggle
   autosaves by itself: in the traced edit, `UpdateKernelDraft` was sent 7.6 s
   after the change and "Draft saved" returned at 8.2 s. Reloading before that
   lost the edit. "Draft saved" can also refer to an earlier edit. A tool must
   not report success until the save for _its_ edit has completed.
   A simple detector (request seen + label) also missed one save that had
   worked, so this needs a more reliable signal.
2. **Deleting several cells quickly opens a blocking `confirm()`.** The page
   freezes until it is answered.
3. **Cell IDs change on page reload.** Never cache them across reloads.
4. **Two frames.** Cells and kernel live in the
   `kkb-production.jupyter-proxy.kaggle.net` iframe; session, accelerator,
   internet, inputs and versions live in the kaggle.com page.
5. **Session URLs contain credentials.** Redact them before anything leaves
   the iframe.

## Not tested

- Secrets, Save Version, creating a notebook from the UI
- GPU/TPU sessions; changing accelerator or internet while a session is running
- Tab hidden for more than 5 minutes in a row (stricter Chrome throttling), or
  the computer asleep or locked
- Large notebooks, very large outputs, or a person editing at the same time
- Connecting straight to the Kaggle Jupyter Server URL

## Phase 0 results

| Question                                                   | Answer                                                                                                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Is there a reliable save signal?                           | **Yes, two.** (1) The page's own `fetch` to `UpdateKernelDraft`: an edit is saved when a request that started after it returns 200. (2) The official MCP's `get_notebook_info` returns the current draft, not only saved versions, so it can confirm independently.                                                                                                          |
| How long does a save take?                                 | **Up to about 31 s.** Autosaves were about 30 s apart (30.3 s and 29.4 s measured). Synthetic Ctrl+S, blur and visibilitychange events did not trigger one sooner. This replaces the "about 7 s" impression above.                                                                                                                                                           |
| Can several cells be deleted without the blocking box?     | Yes. Four deletions spaced 2 s, 1 s and 0.5 s apart all passed without it.                                                                                                                                                                                                                                                                                                   |
| Can a dataset be attached live?                            | Yes. Add Input accepts a dataset URL, giving one exact match. Files were visible to the running kernel after 2.7 s, under `/kaggle/input/datasets/<owner>/<slug>/`. Removing it also worked live.                                                                                                                                                                            |
| Do signed-in official MCP calls work with the CLI's token? | Yes, with `~/.kaggle/access_token` as a bearer token (quota and notebook info).                                                                                                                                                                                                                                                                                              |
| Does closing the tab end the session?                      | No. After closing and reopening the notebook, the session was still running and usable.                                                                                                                                                                                                                                                                                      |
| Does it work while the tab is hidden?                      | **Yes, up to about 3 minutes in a row.** The user browsed in another tab during a 7-minute test. 5 of 8 cell runs happened with the page truly hidden (no frames drawn); all returned complete output in 3.3-4.5 s, and autosave kept running. Page timers slowed to about 1 s, so tools should rely on messages and keep their timers in the extension's background worker. |

## Phase 1 live results

`scripts/live-check.mjs` passed all 17 checks on a real notebook (CPU session):
open, run, fix a broken cell, fetch a plot, partial output, interrupt, confirm
the save, approve a restart, decline a deletion, restore, stop.

Learned on the way:

- **Kaggle does not autosave in a tab that has never been shown.** Edits made in
  a tab opened in the background were not saved after 45 s, confirmed with the
  official API. After the tab was shown once, saves worked. `notebook_open` now
  brings such a tab to the front.
- **The editor is ready before the notebook is loaded.** Settings, and possibly
  cells, arrive later. `notebook_open` now waits for them.

Still to check: more than 5 minutes hidden in a row, and edits surviving a page
reload through the real extension (shown in phase 0 with the spike).

## Phase 2 live results

`scripts/live-check-official.mjs` passed all 12 checks: quota, create, refuse a
taken title, read and lint without Chrome, full run (39 s), log, download, and
settings kept afterwards. The Kaggle facts it relies on are listed in the
[phase 2 plan](superpowers/plans/2026-12-23-phase-2-official-tools.md).

The live notebook check passed all 17 again with the updated extension.

A full GPU run also worked, after approval in Chrome: two Tesla T4s, both seen by
PyTorch. It **queued for over 12 minutes**, then ran in under a minute. Kaggle omits the
status of a queued run, so an empty answer means "queued".

Not checked live: TPU runs, and questions asked through the agent's own prompt
when Chrome is not connected (covered by automated tests).

## Phase 3 live results

`scripts/live-check-data.mjs` passed all 18 checks: folder to dataset, new
version, notebook run on the updated data, internet and GPU settings, attaching
and detaching, and a declined submission.

Learned on the way:

- The Add Input panel replaces the whole sidebar, so attached data cannot be seen
  until it is closed with its own Close button. Escape hides the sidebar.
- The accelerator stored in the notebook file can be missing or old. The approval
  for GPU use therefore reads the setting shown on the page.
- `kaggle datasets metadata` writes a file that `kaggle datasets version` does not
  accept, so the details are rewritten.

Not checked live: an approved competition submission, attaching competition data
or a notebook's output, a live GPU session, and TPUs.

## After the redesign

An updated extension left its old code in tabs that were already open, and status
then failed there. Page code now carries a build mark and is replaced when it
differs, keeping count of unsaved edits.

The first part of the security review found three things, now fixed: Windows could
run a `kaggle.exe` from the agent's working folder, some credential file names
were not blocked from uploads, and downloads were written without asking.

The live notebook check then passed all 17, on a tab left open during the update.

The second part of the review closed two ways around approvals: turning on
internet, or creating a notebook with it, now asks; and deletions are counted over
an hour, so they cannot be split into small batches. Cells the agent added itself
are not counted. Still by design: an agent may rewrite cells in an allowed
notebook without asking.

An independent review then found five more problems, all fixed: long lists could be
cut in a question without saying so; refused deletions were counted; the agent's
own cells were counted in one batch; a submission showed only the file's name, and
credential files were not refused; and a CPU run of any notebook started without
asking.

With these fixes, all three live checks passed again: notebook 17, official tools
12, datasets 18.
