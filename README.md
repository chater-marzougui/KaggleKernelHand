<img src="docs/assets/logo.svg" alt="" width="72" />

# KaggleKernelHand

Lets an AI agent work on Kaggle the way you do:

- **Live, in a notebook open in Chrome:** read and edit cells, run them, and see
  output and plots as they appear
- **With Chrome closed:** create notebooks, run them in full, read logs and
  download results
- **Machines and data:** choose a GPU or TPU, switch internet, attach data, and
  turn a local folder into a private dataset
- **Everything else:** find and call any of Kaggle's official tools, such as
  competitions, submissions and models

Unofficial. Not affiliated with or endorsed by Kaggle or Google. Early
development.

## Set up

You need Node 22+ and Chrome 123+.

1. `npm install`, then `npm run build`
2. In `chrome://extensions`, turn on Developer mode, choose **Load unpacked**
   and pick `packages/extension/dist`
3. Run `node packages/server/dist/cli.js pair` and paste the key into the
   extension's popup
4. Add the server to your agent. For Claude Code:
   `claude mcp add kagglekernelhand -- node <full path>/packages/server/dist/cli.js`

The extension connects within 30 seconds of the agent starting.

If something does not work, run `node packages/server/dist/cli.js doctor`. It checks
each part of the setup and says how to fix it.

Uploading datasets and submitting also need the official Kaggle CLI:
`pip install kaggle`.

The tools that work without Chrome use your Kaggle API token, from
`~/.kaggle/access_token` or `KAGGLE_API_TOKEN`. Create one at
kaggle.com/settings/api.

## What agents can and cannot do

- In Chrome they can only touch notebooks you allow, asked once per notebook. They
  can read your saved notebooks through Kaggle, but running one you have not
  allowed asks first. You can turn
  each one off, or stop all access through Chrome, from the extension's popup. To
  stop an agent's work through Kaggle's own tools, stop the agent.
- You are asked before anything that uses a GPU or TPU, turning on internet, a
  kernel restart, deleting more than five of your cells within an hour, and any official Kaggle tool that
  changes something. The question appears in Chrome, or in your agent if Chrome
  is not connected.
- Uploading files, saving files to your computer and submitting to a competition
  always ask. You see the file
  list first. Hidden files and common credential files are never uploaded, but do
  check the list.
- Notebooks and datasets they create are private. A full run keeps a notebook's settings.
- An edit is refused if you changed the cell since the agent read it.
- Code they run can read any data and secrets attached to that notebook.
- Session addresses and Kaggle tokens are removed from output, and your API token
  is never shown to the agent. It can still list and read your own notebooks
  through it without asking.

Kaggle saves edits by itself, up to about 31 seconds after a change. Tools report
an edit as pending until that save is seen.

## Develop

- `npm run check` runs formatting, types, build and tests
- `node scripts/live-check.mjs owner/notebook` checks the live tools on a real
  notebook, then restores it. It starts a CPU session and asks you to answer two
  approval windows.
- `node scripts/live-check-official.mjs` checks the tools that work without
  Chrome on a new private notebook, and prints its name for you to delete
- `node scripts/live-check-data.mjs` goes from a folder to a dataset to a
  notebook, and asks you to answer five approval windows
- [Design](docs/superpowers/specs/2026-12-23-kagglekernelhand-design.md) ·
  [Findings about Kaggle](docs/feasibility-findings.md)
