import { build } from 'esbuild';
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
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
  target: 'chrome123',
});
for (const f of ['popup.html', 'approve.html', 'style.css']) cpSync(here(f), here(`dist/${f}`));
cpSync(here('icons'), here('dist/icons'), { recursive: true });
const font = '@fontsource-variable/familjen-grotesk';
const fontFolder = dirname(createRequire(import.meta.url).resolve(`${font}/package.json`));
cpSync(join(fontFolder, 'files/familjen-grotesk-latin-wght-normal.woff2'), here('dist/font.woff2'));
cpSync(join(fontFolder, 'LICENSE'), here('dist/font-LICENSE.txt'));
// The key fixes the extension's ID, which the server checks.
const { key } = JSON.parse(readFileSync(here('key.json'), 'utf8'));
const manifest = JSON.parse(readFileSync(here('manifest.json'), 'utf8'));
writeFileSync(here('dist/manifest.json'), JSON.stringify({ ...manifest, key }, null, 2));
