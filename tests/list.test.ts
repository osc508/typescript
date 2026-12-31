import { expect, test } from "bun:test"
import { connectList, type Element } from "../src/index.ts"

const list: Element = {
  key: "list",
  role: "listbox",
  children: [
    { key: "a", role: "option" },
    { key: "more", role: "group", children: [{ key: "b", role: "option" }] },
    { key: "c", role: "option", hidden: true },
  ],
}

test("connects a field to its list", () => {
  const cases: [Element | undefined, string | undefined, boolean, string, string | undefined][] = [
    [list, "a", false, "field", "a"],
    [list, "a", true, "a", undefined],
    [list, "b", true, "b", undefined],
    [list, "c", true, "field", undefined],
    [list, "gone", true, "field", undefined],
    [list, undefined, true, "field", undefined],
    [undefined, "a", true, "field", undefined],
  ]
  for (const [shown, current, atItem, focus, active] of cases) {
    const field: Element = { key: "field", role: "combobox" }
    expect(connectList(field, shown, { current, atItem })).toBe(focus)
    expect(field.activeDescendant).toBe(active)
    expect(field.controls).toEqual(shown && ["list"])
    expect(field.expanded).toBe(shown !== undefined)
  }
})

test("doesn't say that a textbox is expanded", () => {
  const field: Element = { key: "field", role: "textbox" }
  expect(connectList(field, list, { current: "a", atItem: false })).toBe("field")
  expect(field.expanded).toBeUndefined()
})
