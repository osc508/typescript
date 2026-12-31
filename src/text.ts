import type { Selection } from "./element.ts"
import { codePointOffset, maxText } from "./node.ts"

const escapes = /\x1b(?:\[[0-?]*[ -/]*[@-~]|[\]PX^_][^\x07\x1b]*(?:\x07|\x1b\\)|[ -/]*[0-~])/g
const drawing = /[\x00-\x1f\x7f-\x9f\u2500-\u259f]/g
const spinner = /^[\u2800-\u28ff]$/

/**
 * Text as one line, for a label. It takes out what only means something to the eye: colors and other escape sequences,
 * box drawing and blocks, a braille pattern on its own, which is a frame of a spinner, and the spaces and line breaks that
 * line things up.
 */
export function oneLine(text: string): string {
  return text
    .replace(escapes, "")
    .replace(drawing, " ")
    .split(/\s+/)
    .filter((word) => word && !spinner.test(word))
    .join(" ")
}

const isSpace = (byte: number | undefined) => byte === 0x20 || (byte !== undefined && byte >= 0x09 && byte <= 0x0d)

/**
 * Splits text into parts that each fit into one label or one announcement, which are cut off otherwise. It splits at
 * line ends or spaces if it can, and drops the spaces there. Empty text has no parts.
 */
export function splitText(text: string): string[] {
  const bytes = Buffer.from(text)
  if (bytes.length <= maxText) return text ? [text] : []
  const parts: string[] = []
  let start = 0
  while (bytes.length - start > maxText) {
    let end = start + maxText
    while ((bytes[end]! & 0xc0) === 0x80) end--
    let cut = end
    if (!isSpace(bytes[end])) {
      const line = bytes.lastIndexOf(0x0a, end - 1)
      while (cut > start && !isSpace(bytes[cut])) cut--
      if (line >= start + maxText / 2) cut = line
      else if (!isSpace(bytes[cut])) cut = end
    }
    let last = cut
    while (last > start && isSpace(bytes[last - 1])) last--
    if (last > start) parts.push(bytes.toString("utf8", start, last))
    start = cut
    while (isSpace(bytes[start])) start++
  }
  if (start < bytes.length) parts.push(bytes.toString("utf8", start))
  return parts
}

/** A caret at an index into a JavaScript string, for an element whose value the string is. */
export function caret(text: string, index: number): Selection {
  const offset = codePointOffset(text, index)
  return { anchor: offset, focus: offset }
}
