<div align="center">
  <img src="docs/assets/logo.svg" alt="" width="88" />
  <h1>KaggleKernelHand</h1>
  <p><strong>Let your AI agent work in your Kaggle notebooks, while you stay in charge.</strong></p>
</div>

![The extension's popup, showing which notebooks agents may use and what they did, next to a window asking whether to upload three files](docs/assets/screenshot.png)

Kaggle's own tools let an agent run a whole notebook and wait. KaggleKernelHand
lets it work the way you do: change one cell, run it, look at the plot, fix the
mistake, carry on. You can watch it happen in the notebook you have open.

It is an [MCP](https://modelcontextprotocol.io) server and a Chrome extension,
and works with Claude Code and other MCP clients.

> This is a personal project, shared as is. It is not affiliated with or endorsed
> by Kaggle or Google. The live part relies on how Kaggle's website works today,
> so a change there can break it.

## What an agent can do

**In a notebook open in Chrome**

- Read, add, change, move and delete cells
- Run cells, follow the output as it appears, and see plots
- Start and stop the session, interrupt code, restart the kernel
- Choose a GPU or TPU, switch internet, attach datasets and other data

**With Chrome closed**

- List, create and read notebooks, and check them for mistakes
- Run a whole notebook on Kaggle, read its log and download the results
- Turn a local folder into a private dataset, or update one
- Submit to a competition
- Find and call any of Kaggle's official tools

Try asking your agent:

> Open my notebook me/house-prices, find out why the third cell fails, and fix it.

> Make a private dataset from the folder C:/data/houses, then a notebook that
> loads it and plots the price distribution.

## Set up

You need [Node](https://nodejs.org) 22 or newer and Chrome 123 or newer.

1. **Build it**

   ```sh
   git clone https://github.com/chater-marzougui/KaggleKernelHand.git
   cd KaggleKernelHand
   npm install
   npm run build
   ```

2. **Load the extension.** Open `chrome://extensions`, turn on **Developer
   mode**, choose **Load unpacked** and pick the folder
   `packages/extension/dist`.

3. **Pair them.** Run `npm run pair`, then paste the key into the extension's
   popup. You do this once.

4. **Add it to your agent.** For Claude Code, with the full path to your copy:

   ```sh
   claude mcp add --scope user kagglekernelhand -- node /path/to/KaggleKernelHand/packages/server/dist/cli.js
   ```

   Other MCP clients need the same command: `node`, with that path.

5. **Connect your Kaggle account,** for everything that works without Chrome.
   Create a token at [kaggle.com/settings/api](https://www.kaggle.com/settings/api)
   and save it in `~/.kaggle/access_token`. To upload datasets and submit to
   competitions, also run `pip install kaggle`.

The extension connects within 30 seconds of your agent starting. If something
does not work, `npm run doctor` checks each part and says how to fix it.

After updating with `git pull`, run `npm install` and `npm run build` again,
reload the extension, and restart your agent.

## Staying in charge

An agent can be wrong, or be misled by text in a notebook. So the decisions that
matter are yours. A window opens in Chrome, or your agent's own prompt if Chrome is
not connected:

| It always asks before                              | Why                                    |
| -------------------------------------------------- | -------------------------------------- |
| Using a notebook in Chrome for the first time      | You choose which ones                  |
| Running a whole notebook you have not allowed      | It runs all the code in it             |
| Using a GPU or TPU                                 | It costs weekly quota                  |
| Turning on internet                                | Code could send your data elsewhere    |
| Uploading files, or saving files to your computer  | You see the list first                 |
| Submitting to a competition                        | It counts on your record               |
| Restarting the kernel                              | Variables are lost                     |
| Deleting more than five of your cells in an hour   | It cannot be done little by little     |
| Any other official Kaggle tool that changes things | Only tools known to just read are free |

No answer within two minutes counts as no.

- **Your typing is safe.** An edit is refused if you changed the cell since the
  agent read it.
- **"Saved" means saved.** Kaggle saves edits by itself, up to about 31 seconds
  later. They are reported as pending until that save is seen.
- **Private by default.** Notebooks and datasets it creates are private. Hidden
  files and common credential files are left out of uploads, but do check the
  list.
- **Tokens stay hidden.** Your Kaggle token is never shown to the agent, and
  session addresses are removed from output.

### Know the limits

- In a notebook you allow, the agent can rewrite cells without asking. For
  important work, save a version on Kaggle first.
- Code it runs can use any data and secrets attached to that notebook.
- It can list and read your saved notebooks through your Kaggle token without
  asking.
- **Stop all agents** in the popup cuts access through Chrome. To stop its work
  through Kaggle's official tools too, stop the agent itself.
- A full run cannot be cancelled from here, and GPU runs can wait in Kaggle's
  queue for many minutes.

## How it works

```
your agent ── MCP ── server on your computer ─┬─ Kaggle's official tools
                                              └─ Chrome extension ── your open notebook
```

The server listens only on your own computer. It and the extension prove to each
other that they hold the pairing key before anything else is exchanged. The
rules for open notebooks are enforced in the extension, not left to the agent.

Using only Kaggle's official tools means running the whole notebook for every
change. The extension fills that gap, by working in the editor page itself.

## Develop

| Command                                      | What it does                                  |
| -------------------------------------------- | --------------------------------------------- |
| `npm run check`                              | Formatting, types, build and automated tests  |
| `node scripts/live-check.mjs owner/notebook` | Tries the live tools, then restores the cells |
| `node scripts/live-check-official.mjs`       | Tries the tools that work without Chrome      |
| `node scripts/live-check-data.mjs`           | Goes from a folder to a dataset to a notebook |

The live checks use your real Kaggle account, without GPU time. They ask you to
answer approval windows, and the last two print what they created so you can
delete it.

More: [the design](docs/superpowers/specs/2026-12-23-kagglekernelhand-design.md)
and [what was learned about Kaggle](docs/feasibility-findings.md).

## Licence

[MIT](LICENSE). The notebook checking code comes from
[Kaggle Lint](https://github.com/chater-marzougui/kaggle-lint), also MIT. The
typeface is Familjen Grotesk, under the SIL Open Font License.
