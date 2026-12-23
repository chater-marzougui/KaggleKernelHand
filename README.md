# KaggleKernelHand

An MCP server that lets agents work on Kaggle the way a person does: official
Kaggle MCP/CLI wherever they work, plus a Chrome extension for the live
notebook editor.

Status: design stage. Nothing here is the product yet.

- `docs/superpowers/specs/` - the design
- `docs/feasibility-findings.md` - what was tested on live Kaggle

- `spike/extension/` - throwaway extension used to test live notebook control.
  Load it unpacked, and remove it from Chrome when testing is finished.
- `spike/smoke-test.js` - checks it against a fake notebook:
  `node spike/smoke-test.js spike/extension/spike.js`
