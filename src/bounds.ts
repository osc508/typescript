import type { Bounds } from "./element.ts"

/**
 * The part of the bounds that's inside `to`, such as the screen or the pane that the element is in. It's undefined if no
 * cell of them is, or if there are no bounds.
 */
export function clipBounds(bounds: Bounds | undefined, to: Bounds | undefined): Bounds | undefined {
  if (!bounds || !to) return undefined
  const col = Math.max(bounds.col, to.col)
  const row = Math.max(bounds.row, to.row)
  const cols = Math.min(bounds.col + bounds.cols, to.col + to.cols) - col
  const rows = Math.min(bounds.row + bounds.rows, to.row + to.rows) - row
  return cols > 0 && rows > 0 ? { col, row, cols, rows } : undefined
}

/**
 * The smallest rectangle around both, such as for a label and the field next to it. One that's undefined or has no cells
 * doesn't count, and without any other it's undefined.
 */
export function unionBounds(a: Bounds | undefined, b: Bounds | undefined): Bounds | undefined {
  if (!hasCells(a)) return hasCells(b) ? b : undefined
  if (!hasCells(b)) return a
  const col = Math.min(a.col, b.col)
  const row = Math.min(a.row, b.row)
  const cols = Math.max(a.col + a.cols, b.col + b.cols) - col
  const rows = Math.max(a.row + a.rows, b.row + b.rows) - row
  return { col, row, cols, rows }
}

const hasCells = (bounds: Bounds | undefined): bounds is Bounds => !!bounds && bounds.cols > 0 && bounds.rows > 0
