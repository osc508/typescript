import { expect, test } from "bun:test"
import { type Bounds, clipBounds, unionBounds } from "../src/index.ts"

const at = (col: number, row: number, cols: number, rows: number): Bounds => ({ col, row, cols, rows })

test("clips bounds", () => {
  const pane = at(10, 5, 20, 10)
  const cases: [Bounds | undefined, Bounds | undefined][] = [
    [at(12, 6, 3, 1), at(12, 6, 3, 1)],
    [at(-5, -5, 80, 24), pane],
    [at(5, 14, 10, 4), at(10, 14, 5, 1)],
    [at(25, 3, 10, 4), at(25, 5, 5, 2)],
    [at(30, 5, 5, 1), undefined],
    [at(10, 0, 5, 5), undefined],
    [at(12, 6, 0, 1), undefined],
    [at(12, 6, 3, -1), undefined],
    [at(NaN, 6, 3, 1), undefined],
    [undefined, undefined],
  ]
  for (const [from, expected] of cases) {
    expect(clipBounds(from, pane)).toEqual(expected)
    expect(clipBounds(pane, from)).toEqual(expected)
  }
})

test("joins bounds", () => {
  const label = at(2, 3, 6, 1)
  const cases: [Bounds | undefined, Bounds][] = [
    [at(10, 3, 20, 1), at(2, 3, 28, 1)],
    [at(-1, 5, 4, 2), at(-1, 3, 9, 4)],
    [at(3, 3, 1, 1), label],
    [at(50, 50, 0, 1), label],
    [undefined, label],
  ]
  for (const [other, expected] of cases) {
    expect(unionBounds(label, other)).toEqual(expected)
    expect(unionBounds(other, label)).toEqual(expected)
  }
  expect(unionBounds(undefined, at(1, 1, 0, 0))).toBeUndefined()
})
