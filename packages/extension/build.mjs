import { build } from 'esbuild';
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
rmSync(here('dist'), { recursive: true, force: true });
await build({
  entryPoints: ['background', 'popup', 'approve', 'inject/page', 'inject/notebook'].map((n) =>
    here(`src/${n}.ts`),
  ),
  outbase: here('src'),
  outdir: here('dist'),
  bundle: true,
  format: 'iife',
  target: 'chrome116',
});
for (const f of ['popup.html', 'approve.html', 'style.css']) cpSync(here(f), here(`dist/${f}`));
// The key fixes the extension's ID, which the server checks.
const { key } = JSON.parse(readFileSync(here('key.json'), 'utf8'));
const manifest = JSON.parse(readFileSync(here('manifest.json'), 'utf8'));
writeFileSync(here('dist/manifest.json'), JSON.stringify({ ...manifest, key }, null, 2));
