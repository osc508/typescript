import { expect, test } from "bun:test"
import { format, type Element, type Tree } from "../src/index.ts"
import { changes, Compiler, encode, fullUpdate, typed } from "../src/node.ts"
import { fromSequence, Scanner, type TerminalEvent } from "../src/wire.ts"

/**
 * The spec's shared examples of what a terminal sends. The file is a copy of
 * https://github.com/osc508/spec/blob/main/tests/replies.json.
 */
const replies: { name: string; node?: { multiline?: boolean }; reads: string[]; expect: object[] }[] =
  await Bun.file(new URL("replies.json", import.meta.url)).json()

/** A message as the examples write it. */
function describe(event: TerminalEvent, lines: boolean) {
  if (event.kind === "capabilities") return { kind: event.kind, ...event.capabilities }
  if (event.kind === "demand") return { kind: event.kind, reason: event.resync ? 1 : 0 }
  if (event.kind === "idle") return { kind: event.kind }
  const { node, action } = event
  const about = { kind: event.kind, node, action: action.name }
  if (action.name === "custom") return { ...about, custom_id: action.customId }
  if (action.name === "set_selection") return { ...about, ...action.selection }
  if (action.name !== "set_value") return about
  return action.value === undefined ? { ...about, num: action.num } : { ...about, value: typed(action.value, lines) }
}

test.each(replies)("$name", ({ node, reads, expect: expected }) => {
  const scanner = new Scanner()
  const found = reads
    .flatMap((read) => scanner.scan(read).sequences)
    .map(fromSequence)
    .filter((event) => event !== undefined)
    .map((event) => describe(event, node?.multiline === true))
  expect(found).toEqual(expected as typeof found)
})

/** An element as the examples write it, with keys where the protocol has ids. */
type SharedElement = Omit<
  Element,
  "bounds" | "customActions" | "hasPopup" | "selection" | "labelledBy" | "describedBy" | "children"
> & {
  bounds?: [number, number, number, number]
  custom_actions?: Element["customActions"]
  has_popup?: Element["hasPopup"]
  selection?: Element["selection"]
  labelled_by?: string[]
  described_by?: string[]
  active_descendant?: string
  children?: SharedElement[]
}
type SharedTree = Omit<Tree, "root"> & { root: SharedElement }

/**
 * The spec's shared examples of trees and what's sent for them. The file is a copy of
 * https://github.com/osc508/spec/blob/main/tests/trees.json.
 */
const trees: {
  name: string
  tree: SharedTree
  update: object
  format: string
  then?: SharedTree
  change?: object | null
}[] = await Bun.file(new URL("trees.json", import.meta.url)).json()

function element(json: SharedElement): Element {
  const { bounds, custom_actions, has_popup, labelled_by, described_by, active_descendant, children, ...rest } = json
  return {
    ...rest,
    bounds: bounds && { col: bounds[0], row: bounds[1], cols: bounds[2], rows: bounds[3] },
    actions: rest.actions as Element["actions"],
    customActions: custom_actions,
    hasPopup: has_popup,
    labelledBy: labelled_by,
    describedBy: described_by,
    activeDescendant: active_descendant,
    children: children?.map(element),
  }
}

test.each(trees)("$name", (example) => {
  const compiler = new Compiler()
  const tree = { ...example.tree, root: element(example.tree.root) }
  expect(format(tree)).toBe(example.format)
  const first = compiler.compile(tree, 2000)
  expect(JSON.parse(encode(fullUpdate(first, "t", 1)))).toEqual(example.update)
  if (!example.then) return
  const next = compiler.compile({ ...example.then, root: element(example.then.root) }, 2000)
  const change = changes(first, next, 2)
  expect(change ? JSON.parse(encode(change)) : null).toEqual(example.change ?? null)
})
