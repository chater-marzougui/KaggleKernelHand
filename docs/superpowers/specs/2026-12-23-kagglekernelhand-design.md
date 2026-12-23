# KaggleKernelHand design

Status: approved by the owner on 2026-12-23. Phase 0 done the same day.
Built the same day through phase 3. The owner then decided to keep it a personal
tool: phase 4 (npm and the Chrome Web Store) is dropped, and `npx` commands below
are `npm run` commands instead.
Evidence: [feasibility findings](../../feasibility-findings.md).
Items marked **(call)** are choices made by the author, not by the owner.

## 1. Intent

Let an AI agent do on Kaggle what a person does by hand: create a notebook,
edit and run its cells, read the results, choose the machine, attach data,
publish datasets and submit.

The official Kaggle MCP and CLI cover batch work well. They cannot edit or run
single cells in the live editor. KaggleKernelHand uses the official tools
wherever they work and a Chrome extension for the rest.

### Goals

1. An agent can work cell by cell in a live notebook the user can watch.
2. An agent can do batch work with no browser open.
3. One MCP server gives access to both, and says plainly which one it used.
4. Nothing costly, public or irreversible happens without the user's yes.
5. When Kaggle changes its site, live tools fail clearly and batch tools
   keep working.

### Non-goals

- Replacing or re-wrapping all 76 official MCP tools one by one
- Colab or generic Jupyter support
- Remote or multi-user hosting: the server runs on the user's machine
- Firefox or Safari
- Deleting whole notebooks or datasets in the first version: do that on Kaggle
- Cancelling a full run: the official tool needs a session number that Kaggle
  does not reveal
- Attaching models: they need a variation chosen by hand

### Anti-goals: a failure even if it works

- Keep-alive tricks to beat Kaggle's idle limit or quotas
- Crawling or bulk-scraping Kaggle pages
- More than one Kaggle account
- Reporting "saved" or "done" when it is not known to be true
- Letting the agent see Kaggle tokens or session URLs

## 2. Approaches considered

| Approach                      | For                                                     | Against                                                                    |
| ----------------------------- | ------------------------------------------------------- | -------------------------------------------------------------------------- |
| A. API only                   | Simple, no browser                                      | Every change reruns the whole notebook; no live state                      |
| B. Connect to the session URL | Real live kernel                                        | User copies a URL each session; edits don't reach the Kaggle notebook      |
| **C. Hybrid**                 | Live cells, visible to the user, plus robust batch work | More to build; live tools need Chrome and depend on undocumented internals |

C is chosen. The owner approved proceeding with it after the feasibility test.

## 3. Architecture

```
MCP client (Claude Code, Cursor, ...)
      | stdio
      v
+------------------- server (Node) -------------------+
| tools -> policy (approval) -> router                |
|                                |          |         |
|                         official backend  live backend
+--------------------------------|----------|---------+
                 HTTPS / kaggle CLI          | WebSocket, 127.0.0.1 only
                                 v          v
                           Kaggle API   Chrome extension
                                          background worker
                                           |            |
                                   kaggle.com page   notebook iframe
                                   (session, GPU,    (cells, kernel)
                                    save status)
```

### Packages (npm workspaces, TypeScript)

| Package              | Responsibility                                                                                      | Depends on |
| -------------------- | --------------------------------------------------------------------------------------------------- | ---------- |
| `packages/protocol`  | Message types and zod schemas shared by server and extension; protocol version                      | nothing    |
| `packages/server`    | MCP tools, approval policy, routing, both backends, linting. Published to npm as `kagglekernelhand` | protocol   |
| `packages/extension` | Chrome MV3 extension: transport, page adapters, approval UI                                         | protocol   |

**(call)** MCP SDK v2 (`@modelcontextprotocol/server`), `ws`, `zod` 4. Node 22+,
Chrome 116+ (WebSocket traffic keeps the background worker alive from that
version, with a ping every 20 s).

### Kaggle adapters

Everything that knows Kaggle's internals sits in two files in the extension, so
a Kaggle change breaks one known place:

- `adapters/notebookFrame.ts` (MAIN world, Jupyter iframe): cells, outputs,
  kernel. Starts from kaggle-lint's `pageExtractor.ts` technique.
- `adapters/kagglePage.ts` (kaggle.com page): session start/stop, accelerator,
  internet, inputs, draft-save status.

Each adapter has a `probe()` that checks the internals it needs and returns a
list of available capabilities. Live tools check it first. A missing capability
returns `KAGGLE_UI_CHANGED` with the batch alternative.

## 4. Tools

About 20 tools **(call)**, because a long list makes agents choose worse. "Ask"
means the user must approve (section 6).

### Orientation

| Tool         | Does                                                                           | Backend | Ask |
| ------------ | ------------------------------------------------------------------------------ | ------- | --- |
| `kkh_status` | Extension and account state, connected notebooks, session, quota, capabilities | both    | no  |

### Notebooks

| Tool               | Does                                                  | Backend                             | Ask                     |
| ------------------ | ----------------------------------------------------- | ----------------------------------- | ----------------------- |
| `notebook_list`    | Find the user's notebooks                             | official                            | no                      |
| `notebook_create`  | New private notebook, saved without running           | official                            | no                      |
| `notebook_open`    | Open a notebook in Chrome and connect to it           | live                                | first time per notebook |
| `notebook_read`    | Cells with handles, hashes and short outputs          | live, else official (current draft) | no                      |
| `notebook_edit`    | Batch of insert / replace / move / delete             | live                                | see 6                   |
| `notebook_lint`    | Ruff over the whole notebook, mapped to cells         | local                               | no                      |
| `notebook_run_all` | Save a version and run it on Kaggle, returns a run id | official                            | GPU/TPU                 |
| `run_status`       | State, logs and output files of a batch run           | official                            | no                      |

### Live cells and kernel

| Tool             | Does                                                       | Backend | Ask          |
| ---------------- | ---------------------------------------------------------- | ------- | ------------ |
| `cell_run`       | Run one or more cells, wait up to a limit, return outputs  | live    | no           |
| `cell_output`    | Page through long or still-growing output; return an image | live    | no           |
| `code_run`       | Run code on the kernel without adding a cell               | live    | no           |
| `kernel_control` | Interrupt or restart                                       | live    | restart only |

### Environment

| Tool              | Does                                                               | Backend | Ask                |
| ----------------- | ------------------------------------------------------------------ | ------- | ------------------ |
| `session_control` | Start or stop the interactive session                              | live    | start with GPU/TPU |
| `environment_set` | Accelerator, internet                                              | live    | GPU/TPU            |
| `notebook_inputs` | List, attach or detach datasets, competitions and notebook outputs | live    | no                 |

### Data and competitions

| Tool                 | Does                                     | Backend | Ask                                       |
| -------------------- | ---------------------------------------- | ------- | ----------------------------------------- |
| `dataset_create`     | New dataset from a local folder, private | CLI     | yes: uploads local files                  |
| `dataset_update`     | New version from a local folder          | CLI     | yes                                       |
| `competition_submit` | Submit a file or notebook version        | CLI     | yes, shows remaining submissions if known |

### Everything else

| Tool               | Does                                                  | Backend  | Ask                          |
| ------------------ | ----------------------------------------------------- | -------- | ---------------------------- |
| `kaggle_find_tool` | Search the official MCP's tools and show their inputs | official | no                           |
| `kaggle_call_tool` | Call one of them                                      | official | unless on the read-only list |

The read-only list is a fixed allowlist in the source (`search_*`, `list_*` and
`get_*` names reviewed by hand). Unknown names always ask.

## 5. Behaviour that matters

### Finding a cell

Kaggle's cell IDs change on every page reload. So:

- `notebook_read` returns a short handle (such as `kqz.3`) and a content hash for
  each cell. The first part identifies the page load, so an old handle can never
  match a different cell.
- `notebook_edit` must send the hash it read for any cell it replaces, moves or
  deletes. If the cell changed since, the edit fails with `CELL_CHANGED` and
  returns the current text. This protects the user's own typing.
- After a reload, old handles fail with `STALE_HANDLE`. They are never guessed.
- A batch is checked in full before anything is applied.

### Saving

Jupyter's save does not reach Kaggle, and the "Draft saved" label can belong to
an earlier edit. So the extension watches the page's own draft-save request and
response:

- A batch is `saved` only when a draft save whose upload _started at least 1 s
  after it_ returns success. The upload starts before the draft request, so
  timing the draft request alone could wrongly count an edit made in between.
- Kaggle autosaves at most every 30 s and this cannot be sped up, so
  `notebook_edit` returns at once with `saved: "pending"`. The extension keeps
  tracking the batch in the background.
- `kkh_status` reports pending edits, and can wait up to 40 s for them. Tools
  that reload or leave the page wait the same way, then refuse if still pending.
- If no request is seen in 40 s, the server compares the draft returned by the
  official `get_notebook_info` with the live cells. If that fails too, the batch
  is reported as `saved: "unknown"`, never as saved.

Phase 0 confirmed both signals on live Kaggle.

### Running

- `cell_run` returns when the cell finishes or after `wait_seconds` (default 30,
  maximum 120). A longer run returns `running` and the agent polls `cell_output`.
- Text output is cut to 4,000 characters per cell (start and end kept), with the
  full length stated. Images are returned as MCP images, one at a time on request.
- `cell_run` and `code_run` fail with `NO_SESSION` when none is running. They
  never start one silently.
- `notebook_run_all` lints first and returns the findings with the run, because a
  full run takes a while. They do not block it: linters can be wrong. Live cells
  are quick, so `cell_run` does not lint; `notebook_lint` is there for that.
- `notebook_run_all` resends all current settings, because Kaggle drops any that
  are left out. If they cannot be read in full, it refuses to run.
- `run_download` saves a run's files locally and never replaces an existing file.
  The agent sees file names only, never the signed addresses.

### Deleting cells

Kaggle opens a blocking confirmation when several cells are deleted quickly. The
extension applies deletions one at a time, 1 s apart (0.5 s already avoided it
in phase 0). The box is never suppressed or auto-answered. If it appears, the tool
returns `USER_ACTION_NEEDED` and says what to click.

### Choosing a backend

Live tools need the notebook open in Chrome. Without it, the error names the
batch alternative. The server never silently switches a live request to a batch
run, since that costs time and quota. Every result says `via: "live"`,
`"official"`, `"cli"` or `"local"`.

A batch run uses the last draft or version the official API sees, which may lag
behind the open page. `notebook_run_all` therefore refuses while a live edit is
unsaved.

## 6. Safety

### Approval

Approval comes from the user, never from tool arguments. Rules for live actions
are enforced in the extension, out of the agent's reach; rules for official and
CLI actions are enforced in the server. In order:

1. The extension's own approval window, if connected: the action, target, cost
   and an Approve/Decline button. It opens by itself; a side panel cannot,
   because Chrome only opens one after a click
2. The MCP client's own form prompt (elicitation), if it supports one
3. Otherwise the action is refused, with how to enable approval

Approvals cover one action. Two can last longer, if the user ticks it: GPU use
for the current session, and editing for one notebook. No answer in 2 minutes
counts as no.

**Always ask:** GPU/TPU use, uploads, submissions, making anything public,
restarting the kernel, and deleting more than
five cells in one batch.

### Which notebooks

The extension acts only on notebooks the user has connected, either with a
"Let agents use this notebook" switch or by approving `notebook_open`. A visible
badge shows when an agent is connected, with a Stop button that cuts it off at
once.

### Server-extension connection

- The server listens on `127.0.0.1` only, on the first free port of a fixed
  range of five, so several MCP clients can run together. Once paired, the
  extension looks for servers every 30 s, so `notebook_open` works even when no
  Kaggle tab is open yet.
- Pairing: `npx kagglekernelhand pair` prints a pairing key, which the user
  pastes into the extension once. Both sides keep it.
- On every connection both sides prove they know the secret (HMAC over fresh
  random values from each side), without sending it. This stops other local
  programs from posing as either side.
- The server also rejects any `Origin` except the extension's.
- One server controls a notebook at a time. Another gets `NOTEBOOK_BUSY` until
  2 minutes after the first one's last request.

### Credentials

- The Kaggle token is read from where the CLI already keeps it
  (`KAGGLE_API_TOKEN` or `~/.kaggle/access_token`). It is not copied, logged, or
  sent to the extension.
- Session URLs stay inside the iframe. Output leaving it is scrubbed for Kaggle
  proxy URLs and JWTs.
- Secrets: agents cannot read or create Kaggle Secrets through a tool. Code the
  agent runs can still read secrets attached to a notebook, and the docs say so.

### Untrusted content

Notebook text, outputs, discussions and datasets may contain instructions aimed
at the agent. Results mark this content as untrusted data. The real protection
is that risky actions need the user's approval whatever the agent believes.

### Extension permissions

`storage`, `tabs`, `scripting` and `alarms`, with host access to `www.kaggle.com`, the
Jupyter proxy domain and `127.0.0.1`. No `<all_urls>`, no remote code.

## 7. Errors

Every failure returns a code, one plain sentence, and what to do next:

`EXTENSION_NOT_CONNECTED`, `NOTEBOOK_NOT_OPEN`, `NOTEBOOK_BUSY`, `NO_SESSION`,
`CELL_CHANGED`, `STALE_HANDLE`, `SAVE_PENDING`, `USER_ACTION_NEEDED`,
`APPROVAL_DENIED`, `APPROVAL_UNAVAILABLE`, `KAGGLE_AUTH`, `KAGGLE_UI_CHANGED`,
`KAGGLE_ERROR`, `CLI_MISSING`, `TIMEOUT`.

If the connection drops during an edit or run, the result is "unknown" and the
agent is told to read the notebook again. Edits are never retried automatically.

The CLI is needed only for dataset uploads and submissions. If it is
missing, those tools return `CLI_MISSING` and the rest work.

## 8. Linting

**(call)** The server uses `@astral-sh/ruff-wasm-nodejs`. kaggle-lint's
`buildNotebookSource` and syntax-isolation code is copied in, with a note of its
origin, since that package is not published. Kaggle Lint stays a separate
extension with its small set of permissions.

## 9. Testing

- **Unit:** protocol, approval policy, routing, handles and hashes, save
  tracking, output cutting, scrubbing.
- **Adapters:** against a fake `jupyterapp` and saved Kaggle page fragments.
- **Server and extension together:** a fake extension client covers pairing,
  wrong secret, wrong origin, dropped connection and approval timeouts.
- **Live checklist:** one script against a private test notebook, run by hand
  before each release. CPU only. It restores the notebook afterwards.

CI runs everything except the live checklist, which needs a Kaggle login.

## 10. Plan

Each phase ends with something usable and is planned in detail when it starts.

| Phase                       | Delivers                                                                                                                                                   | Done when                                                                             |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| **0. Remaining risks**      | Tests with the spike: hidden tab, save signal, spacing of deletions, attaching an input, one signed-in official MCP call                                   | Done: see the findings                                                                |
| **1. Live core**            | Repo and CI, pairing, `kkh_status`, `notebook_open/read/edit`, `cell_run`, `cell_output`, `code_run`, `kernel_control`, `session_control` (CPU), approvals | An agent fixes a broken notebook cell by cell and the edits survive a reload          |
| **2. Official tools**       | `notebook_list/create/run_all`, `run_status`, `kaggle_find_tool`, `kaggle_call_tool`, `notebook_lint`                                                      | An agent creates a notebook, runs it in batch and reads the result with Chrome closed |
| **3. Environment and data** | `environment_set`, `inputs_attach`, GPU sessions, `dataset_*`, `competition_submit`                                                                        | An agent goes from a local folder to a dataset to a notebook that uses it             |
| **4. Release**              | User guide, privacy policy, npm, Chrome Web Store, listing as unofficial                                                                                   | A new user is set up from the README alone                                            |

Phases 1 and 2 together are the first public version.

## 11. Risks

| Risk                                 | Response                                                                                                                                                                                         |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Hidden tabs are throttled            | Worked in phase 0 for 3 minutes hidden. Page code reacts to messages; timers live in the background worker. Phase 1 tests more than 5 minutes hidden. Fallback: give the notebook its own window |
| Kaggle changes its frontend          | Adapters, `probe()`, batch tools as fallback                                                                                                                                                     |
| Kaggle objects to UI automation      | Acts only in notebooks the user connected, at human scale, using the official API first. Terms to be read in full before release                                                                 |
| Kaggle adds live sessions to its MCP | Swap the live backend; the tools stay the same                                                                                                                                                   |
| "Kaggle" in the product name         | Kaggle is a trademark: describe the project as unofficial everywhere, and check the naming rules before the store listing                                                                        |

## 12. Left to the builder

Exact schemas and wording, side panel layout, port range, hash length, build
tooling, and the structure inside each package.
