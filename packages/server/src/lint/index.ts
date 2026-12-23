import { PositionEncoding, Workspace } from '@astral-sh/ruff-wasm-nodejs';
import { lintNotebookWithSyntaxIsolation } from './lintWithSyntaxIsolation';

export interface Finding {
  /** Position of the cell in the notebook, counting from 1. */
  cell: number;
  line: number;
  code: string;
  message: string;
}

/** Lints the notebook as one program, so names carry over between cells. */
export async function lintCells(cells: { type: string; source: string }[]): Promise<Finding[]> {
  const code = cells.flatMap((c, i) =>
    c.type === 'code' && c.source.trim() ? [{ code: c.source, cellIndex: i }] : [],
  );
  if (code.length === 0) return [];
  const found = await lintNotebookWithSyntaxIsolation(
    code,
    'ruff',
    async (source) => {
      const workspace = new Workspace(
        // E402: imports below the top are normal in notebooks.
        { lint: { select: ['E4', 'E7', 'E9', 'F'], ignore: ['E402'] } },
        PositionEncoding.Utf16,
      );
      try {
        return workspace.check(source).map((d: any) => ({
          line: d.start_location.row,
          column: d.start_location.column,
          code: d.code ?? '',
          message: d.message,
        }));
      } finally {
        workspace.free();
      }
    },
    (all) => all.length > 0 && all.every((d) => d.code === 'invalid-syntax'),
  );
  return found
    .map((f) => ({ cell: f.cellIndex + 1, line: f.cellLine, code: f.code ?? '', message: f.msg }))
    .sort((a, b) => a.cell - b.cell || a.line - b.line);
}
