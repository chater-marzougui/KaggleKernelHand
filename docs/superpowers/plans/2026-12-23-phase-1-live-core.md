# Phase 1: Live Core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An agent can connect to a notebook open in Chrome, edit and run its cells, read the output, and knows whether edits were saved.

**Architecture:** A Node MCP server (stdio) opens a WebSocket on 127.0.0.1. A Chrome extension connects to it, proves it holds the pairing key, and carries out requests by injecting two adapters into the Kaggle page and its Jupyter iframe with `chrome.scripting`. Approval rules are enforced in the extension, where the agent cannot reach them.

**Tech Stack:** TypeScript, esbuild, vitest, `@modelcontextprotocol/server` 2.x, `ws`, `zod` 4.

**Spec:** `docs/superpowers/specs/2026-12-23-kagglekernelhand-design.md`

## Global Constraints

- Node 22+; Chrome 116+; npm workspaces
- Listen on `127.0.0.1` only; ports 47821-47825
- No Kaggle token, session URL or JWT may leave the Jupyter iframe or reach the agent
- "saved" is reported only for a draft save that began at least 1 s after the edit
- Never suppress or auto-answer Kaggle's own dialogs; no keep-alive behaviour
- Text output limit 4,000 characters per cell; `wait_seconds` default 30, maximum 120
- Deletions are applied 1 s apart; more than 5 in one batch needs approval
- No answer to an approval in 2 minutes counts as no

## Review Focus

1. The user types in a cell between the agent's read and its edit: the edit is refused and nothing in the batch is applied (Task 2)
2. The page is reloaded: old handles fail as stale instead of pointing at another cell (Task 2)
3. An edit lands while an autosave is already uploading: it stays pending (Task 3)
4. A progress bar or huge output: output stays within the limit and readable (Task 2)
5. Another local program or web page connects to the port: it gets nothing (Task 1)

---

### Task 1: Workspace, protocol and authenticated link

**Files:**

- Create: `package.json`, `tsconfig.json`, `.gitignore`, `.prettierrc`, `.github/workflows/ci.yml`
- Create: `packages/protocol/src/index.ts` (constants, `KkhError`, message types), `packages/protocol/src/auth.ts`
- Create: `packages/server/src/browserLink.ts`, `packages/server/src/config.ts`
- Create: `packages/extension/src/serverLink.ts`
- Test: `packages/server/test/link.test.ts`

**Interfaces (produces):**

- `class KkhError extends Error { code: ErrorCode; next: string }`
- `proof(secret: string, role: 'server' | 'extension', nonceE: string, nonceS: string): Promise<string>`
- `class BrowserLink { start(): Promise<number>; request(method: Method, params: object, timeoutMs: number): Promise<unknown>; connected: boolean; close(): Promise<void> }`
- `class ServerLink { constructor(opts: { port, secret, handle: (method, params, serverId) => Promise<unknown>, onChange, createSocket? }); connect(): Promise<boolean>; close(): void }`
- `loadSecret(): string | null`, `createSecret(): string` stored in `~/.kagglekernelhand/config.json` (`KKH_HOME` overrides the folder)

- [ ] **Step 1: Write failing tests** in `link.test.ts`: a paired extension answers a request; a wrong key is rejected by both sides; a foreign or missing `Origin` is refused; requests before authentication are ignored; a dropped connection rejects pending requests; a request that times out rejects with `TIMEOUT`; a handler's `KkhError` keeps its code; a second server takes the next port.
- [ ] **Step 2: Run** `npx vitest run packages/server/test/link.test.ts`. Expected: FAIL, modules missing.
- [ ] **Step 3: Implement.** HMAC-SHA256 with WebCrypto over `role|nonceE|nonceS`. The server proves itself first, so a fake server learns nothing. Constant-time comparison. Handshake must finish in 5 s.
- [ ] **Step 4: Run the tests.** Expected: PASS. **Commit.**

### Task 2: Notebook adapter (Jupyter iframe)

**Files:**

- Create: `packages/extension/src/adapters/notebookFrame.ts`, `outputs.ts`, `scrub.ts`
- Test: `packages/extension/test/notebookFrame.test.ts`, `outputs.test.ts`

**Interfaces (produces):** `createNotebookAdapter(win): NotebookAdapter` with `probe()`, `read()`, `edit(ops)`, `run({ cells, waitMs })`, `output({ cell, offset, image })`, `exec({ code, waitMs })`, `kernel({ action })`, `state()`.

Operations: `{op:'insert', after: handle|'start'|'end', type, source}`, `{op:'replace', cell, hash, source}`, `{op:'move', cell, hash, after}`, `{op:'delete', cell, hash}`. Handles are `<3-letter page id>.<n>`.

- [ ] **Step 1: Write failing tests:** read gives handles and hashes; same handles on a second read; a changed cell fails the whole batch with `CELL_CHANGED` and the current text; a handle from another page load gives `STALE_HANDLE`; insert, replace, move and delete land in the right order; two operations on one cell are refused; deletions are spaced and stop if a cell changes meanwhile; run returns output, stops at the first error, and returns `running` when time is up; no kernel gives `NO_SESSION`; long output keeps its start and end; `\r` progress bars collapse to their last state; ANSI codes, JWTs and proxy URLs are removed; images are listed but only returned on request.
- [ ] **Step 2: Run them.** Expected: FAIL. **Step 3: Implement. Step 4: Run.** Expected: PASS. **Commit.**

### Task 3: Kaggle page adapter

**Files:**

- Create: `packages/extension/src/adapters/kagglePage.ts`
- Test: `packages/extension/test/kagglePage.test.ts` (jsdom)

**Interfaces (produces):** `createPageAdapter(win): PageAdapter` with `probe()`, `sessionRunning()`, `session({ action })`, `markEdit(at)`, `saveState()` returning `{ pending: number, unknown: number, lastSavedAt: number | null }`.

A save counts for an edit when its `StartBlobUpload` began at least 1,000 ms after the edit and its `UpdateKernelDraft` returned OK. An edit not saved after 40 s becomes `unknown`, and `saved` if a later save covers it.

- [ ] **Step 1: Write failing tests:** a later save clears the edit; a save already uploading does not; a failed save does not; 40 s without a save gives `unknown`; the page's own `fetch` still gets its response; start and stop press the right button; a missing button gives `KAGGLE_UI_CHANGED`.
- [ ] **Step 2: Run,** FAIL. **Step 3: Implement. Step 4: Run,** PASS. **Commit.**

### Task 4: Extension background, approvals and popup

**Files:**

- Create: `packages/extension/manifest.json`, `src/background.ts`, `src/controller.ts`, `src/policy.ts`, `src/approvals.ts`, `src/popup.ts`, `popup.html`, `src/approve.ts`, `approve.html`, `build.mjs`
- Test: `packages/extension/test/policy.test.ts`, `controller.test.ts`

**Interfaces:** `approvalFor(method, params, ctx): ApprovalRequest | null`; `class Controller { handle(method, params, serverId): Promise<unknown> }` with its browser access injected, so it can be tested without Chrome.

Permissions: `storage`, `tabs`, `scripting`, `alarms`; hosts `https://www.kaggle.com/*`, `https://kkb-production.jupyter-proxy.kaggle.net/*`, `http://127.0.0.1/*`.

- [ ] **Step 1: Write failing tests:** a notebook that was never allowed is refused for everything but `open`; `open` asks once and remembers; refusal gives `APPROVAL_DENIED`; six deletions ask and five do not; restart asks and interrupt does not; starting with a GPU, or an accelerator that cannot be read, asks; a second server gets `NOTEBOOK_BUSY` until 2 minutes after the first one's last request; Stop refuses requests at once; an invalid notebook name is refused.
- [ ] **Step 2: Run,** FAIL. **Step 3: Implement. Step 4: Run,** PASS; `npm run build` gives a loadable `packages/extension/dist`. **Commit.**

### Task 5: MCP tools and command line

**Files:**

- Create: `packages/server/src/tools.ts`, `src/cli.ts`, `build.mjs`
- Test: `packages/server/test/tools.test.ts`, `packages/server/test/stdio.test.ts`
- Modify: `README.md`

**Tools:** `kkh_status`, `notebook_open`, `notebook_read`, `notebook_edit`, `cell_run`, `cell_output`, `code_run`, `kernel_control`, `session_control`.

- [ ] **Step 1: Write failing tests:** the nine tools are listed; with no extension every live tool returns `EXTENSION_NOT_CONNECTED` and what to do; results carry `via: "live"` and the untrusted-content note; an image comes back as an MCP image; errors show code, sentence and next step; the built program answers over real stdio and prints nothing else to stdout; `pair` prints a key and keeps the existing one unless `--new`.
- [ ] **Step 2: Run,** FAIL. **Step 3: Implement. Step 4: Run** `npm run check` (format, types, tests, build). Expected: PASS. **Commit.**

### Task 6: Live check

- [ ] The user loads `packages/extension/dist`, pairs it, and the server is added to Claude Code.
- [ ] On `kaggle-lint-test`: open, read, fix a broken cell, run it, confirm the save, reload, confirm the edit is there; stale handles refused; an approval accepted and one declined; more than 5 minutes hidden; restore the notebook.
- [ ] Record results in `docs/feasibility-findings.md`. **Commit.**
