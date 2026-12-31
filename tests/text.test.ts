import { expect, test } from "bun:test"
import { caret, oneLine, splitText } from "../src/index.ts"

test.each([
  ["", ""],
  ["  a \n\t b  ", "a b"],
  ["\x1b[1;31mred\x1b[0m text", "red text"],
  ["\x1b]8;;https://example.com\x1b\\link\x1b]8;;\x07", "link"],
  ["\x1b(Bx", "x"],
  ["\x1b]never ends", "never ends"],
  ["│ a ──── b │", "a b"],
  ["█████░░ 50%", "50%"],
  ["⠋ Loading ⠙⠥ x", "Loading ⠙⠥ x"],
  ["a\u00a0\u3000b\u0007c", "a b c"],
  ["● on ✓", "● on ✓"],
])("makes %j one line", (text, line) => {
  expect(oneLine(text)).toBe(line)
})

test.each([
  ["", []],
  [" kept  ", [" kept  "]],
  ["word ".repeat(300), ["word ".repeat(204) + "word", "word ".repeat(95)]],
  ["a".repeat(600) + "\n" + "b b".repeat(200), ["a".repeat(600), "b b".repeat(200)]],
  ["a\n" + "bb ".repeat(400), ["a\n" + "bb ".repeat(340) + "bb", "bb ".repeat(59)]],
  ["a" + "\n".repeat(2000), ["a"]],
  ["é".repeat(1000), ["é".repeat(512), "é".repeat(488)]],
  ["x" + "é".repeat(600), ["x" + "é".repeat(511), "é".repeat(89)]],
  ["😀".repeat(300), ["😀".repeat(256), "😀".repeat(44)]],
])("splits long text", (text, parts) => {
  expect(splitText(text)).toEqual(parts)
})

test("counts a caret in code points", () => {
  expect(caret("a😀b", 3)).toEqual({ anchor: 2, focus: 2 })
})
