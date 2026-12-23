# Phase 2: Official Tools Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** An agent can list, create, read, lint and run notebooks, and reach every official Kaggle tool, with Chrome closed.

**Architecture:** The server calls Kaggle's official MCP over HTTPS with the CLI's token. Risky calls ask the user through the extension if it is connected, else through the MCP client's own prompt, else are refused.

**Spec:** `docs/superpowers/specs/2026-12-23-kagglekernelhand-design.md`

## Facts measured on 2026-12-23

- `save_notebook` **drops attached data that is not repeated**. Every save must resend the current settings.
- A new notebook sent with a title and no slug is refused if the title is taken. Sent with a slug, it adds a version to the existing notebook. So `notebook_create` never sends a slug.
- `get_notebook_info` gives the current draft. A missing notebook gives "Permission 'kernels.get' was denied".
- `list_notebook_session_output` includes the log, so the CLI is not needed here. File addresses contain signed tokens.
- `get_notebook_session_status` gives `{}` when queued or never run.

## Global Constraints

- The Kaggle token and signed file addresses never appear in results, errors or logs
- New notebooks are always private; a run keeps the notebook's current privacy
- GPU/TPU runs, and official tools outside the read-only list, need approval
- Never run a version while live edits are unsaved

## Tasks

1. **Official client** (`official.ts`): token lookup, calls, errors `KAGGLE_AUTH`, `KAGGLE_ERROR`
2. **Approval** (`approver.ts`, extension method `approve`): extension, then client prompt, then `APPROVAL_UNAVAILABLE`
3. **Lint** (`lint/`): copied from kaggle-lint, with `@astral-sh/ruff-wasm-nodejs`
4. **Tools** (`officialTools.ts`): `notebook_list`, `notebook_create`, `notebook_run_all`, `run_status`, `run_download`, `notebook_lint`, `kaggle_find_tool`, `kaggle_call_tool`; `notebook_read` and `kkh_status` work without Chrome
5. **Tidy the live replies:** `session: "off"` instead of `kernel: null`; no `revision` or `title`
6. **Live check** with Chrome closed, on a throwaway notebook

Each task: failing tests, implementation, passing tests, commit.
