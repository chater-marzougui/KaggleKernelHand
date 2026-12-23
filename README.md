# KaggleKernelHand

Lets an AI agent work in your Kaggle notebooks the way you do: read and edit
cells, run them in the live session, and see the output, in a notebook you have
open in Chrome.

Unofficial. Not affiliated with or endorsed by Kaggle or Google. Early
development: only the live notebook tools exist so far.

## Set up

You need Node 22+ and Chrome 116+.

1. `npm install`, then `npm run build`
2. In `chrome://extensions`, turn on Developer mode, choose **Load unpacked**
   and pick `packages/extension/dist`
3. Run `node packages/server/dist/cli.js pair` and paste the key into the
   extension's popup
4. Add the server to your agent. For Claude Code:
   `claude mcp add kagglekernelhand -- node <full path>/packages/server/dist/cli.js`

The extension connects within 30 seconds of the agent starting.

## What agents can and cannot do

- They can only touch notebooks you allow, asked once per notebook. You can turn
  each one off, or stop everything, from the extension's popup.
- You are asked before a session that uses a GPU or TPU, a kernel restart, or
  deleting more than five cells at once.
- An edit is refused if you changed the cell since the agent read it.
- Code they run can read any data and secrets attached to that notebook.
- Session addresses and Kaggle tokens are removed from output. The live tools
  never read your Kaggle API token.

Kaggle saves edits by itself, up to about 31 seconds after a change. Tools report
an edit as pending until that save is seen.

## Develop

- `npm run check` runs formatting, types, build and tests
- `node scripts/live-check.mjs owner/notebook` checks the live tools on a real
  notebook, then restores it. It starts a CPU session and asks you to answer two
  approval windows.
- [Design](docs/superpowers/specs/2026-12-23-kagglekernelhand-design.md) ·
  [Findings about Kaggle](docs/feasibility-findings.md)
