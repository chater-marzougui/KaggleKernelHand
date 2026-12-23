# Phase 3: Environment and Data Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** An agent goes from a local folder to a dataset to a notebook that uses it, on the machine it needs.

**Spec:** `docs/superpowers/specs/2026-12-23-kagglekernelhand-design.md`

## Facts measured on 2026-12-23

- The accelerator menu asks for confirmation before a GPU is set. The extension presses that one button, only after the user has approved the same thing in its own window.
- Add Input accepts a full address, which gives exactly one result.
- `get_competition` gives `max_daily_submissions` and `user_has_entered`.
- **A full run cannot be cancelled:** the official tool needs a session number that no official call returns while the run is going. Left out.
- A new dataset version holds only the files sent with it.

## Tasks

1. **Kaggle page adapter:** `environment`, `setEnvironment`, `inputs`
2. **Extension:** methods `environment` and `inputs`; GPU/TPU asks; refused while a session is running
3. **Server:** `environment_set`, `notebook_inputs`, `dataset_create`, `dataset_update`, `competition_submit`
4. **Live check:** folder, dataset, notebook, result

Uploads leave out hidden files, credentials, links and dependency folders, and the approval lists what is sent. Models are not attached in this version: they need a variation chosen by hand.
