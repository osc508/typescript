import { expect, test } from "bun:test"
import { typed } from "../src/node.ts"
import { fromSequence, Scanner, type TerminalEvent } from "../src/wire.ts"

/**
 * The spec's shared examples of what a terminal sends. The file is a copy of
 * https://github.com/osc508/spec/blob/main/tests/replies.json.
 */
const examples: { name: string; node?: { multiline?: boolean }; reads: string[]; expect: object[] }[] =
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

test.each(examples)("$name", ({ node, reads, expect: expected }) => {
  const scanner = new Scanner()
  const found = reads
    .flatMap((read) => scanner.scan(read).sequences)
    .map(fromSequence)
    .filter((event) => event !== undefined)
    .map((event) => describe(event, node?.multiline === true))
  expect(found).toEqual(expected as typeof found)
})
