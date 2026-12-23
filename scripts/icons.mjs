// Draws the logo and writes every icon size. Run after changing the drawing.
import { writeFileSync } from 'node:fs';
import { Resvg } from '@resvg/resvg-js';

const YELLOW = '#ffc53d';

/** A K: the marker beside a notebook cell, and the arrow that runs it. */
const logo = (tile, bar, arrow) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><rect width="128" height="128" rx="30" fill="${tile}"/><rect x="32" y="28" width="16" height="72" rx="8" fill="${bar}"/><path d="M96 34 60 64l36 30" fill="none" stroke="${arrow}" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

// Heavier and on whole pixels, to stay sharp in the toolbar.
const small = (tile, bar, arrow) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3.500" fill="${tile}"/><rect x="3" y="3" width="2.500" height="10" rx="1" fill="${bar}"/><path d="M12.250 3.750 7.750 8l4.500 4.250" fill="none" stroke="${arrow}" stroke-width="2.250" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const png = (svg, size) =>
  new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();
const out = (path, data) => writeFileSync(new URL(`../${path}`, import.meta.url), data);

// The toolbar can be dark, so the small tiles are a lighter blue.
for (const [name, tile, toolbarTile, bar, arrow] of [
  ['icon', '#1f1b4d', '#3a329b', YELLOW, '#fff'],
  ['stopped', '#6d6b85', '#6d6b85', '#c9c8d6', '#c9c8d6'],
]) {
  out(`packages/extension/icons/${name}-16.png`, png(small(toolbarTile, bar, arrow), 16));
  out(`packages/extension/icons/${name}-32.png`, png(small(toolbarTile, bar, arrow), 32));
  for (const size of [48, 128]) {
    out(`packages/extension/icons/${name}-${size}.png`, png(logo(tile, bar, arrow), size));
  }
}
const svg = `${logo('#1f1b4d', YELLOW, '#fff')}\n`;
out('packages/extension/icons/logo.svg', svg);
out('docs/assets/logo.svg', svg);
