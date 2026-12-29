import { numericActions, type ActionDetail } from "./element.ts"

/** Asks whether the terminal supports the protocol (§6.1). */
export const query = "\x1b[?2508$p"

/**
 * A question every terminal answers, so that no answer to the one before it means no (§6.1), and its answer to this one
 * comes last (§6.6).
 */
export const fence = "\x1b[c"

/** Ends a session. */
export const disable = "\x1b[?2508l"

/** Starts a session. The action modes are reset by the first, so they come after it (§6.2). */
export const enable = (actions: boolean, textActions: boolean) =>
  "\x1b[?2508h" + (actions ? "\x1b[?2509h" : "") + (textActions ? "\x1b[?2510h" : "")

/** The longest input sequence worth keeping: a set_value with the longest value there can be, escaped and in base64. */
export const maxInbound = (6 * 16 * 1024 * 4) / 3 + 256

/** What the terminal can take (§5.1). */
export interface Capabilities {
  /** The largest single escape sequence, in bytes. */
  chunk: number
  /** The largest message, in bytes of JSON. */
  message: number
  /** The most nodes in a tree. */
  nodes: number
  /**
   * What the terminal wants back in every sequence, to tell the program from text that is only printed (§6.2). Never
   * log it. Terminals from before draft 0.3.25 have none.
   */
  key?: string
}

/** What every terminal has to accept. */
export const minimumCapabilities: Capabilities = { chunk: 4 * 1024, message: 256 * 1024, nodes: 2000 }

/** Converts the numbers on the wire, keeping the minimum for anything the terminal sent less of. */
const capabilities = (chunkKiB: number, messageKiB: number, nodes: number): Capabilities => ({
  chunk: Math.max(minimumCapabilities.chunk, chunkKiB * 1024),
  message: Math.max(minimumCapabilities.message, messageKiB * 1024),
  nodes: Math.max(minimumCapabilities.nodes, nodes),
})

/** The session key at the start of `numbers`, if all of it is there and in range (§6.2). */
function sessionKey(numbers: number[]) {
  const key = numbers.slice(0, 3)
  return key.length === 3 && key.every((n) => n >= 1 && n <= 65535) ? key.join(".") : undefined
}

/** A sequence's parameters with the session key, if there is one (§6.2). */
const withKey = (params: string, key: string | undefined) => (key ? `${params}:k=${key}` : params)

/** Says that there's no tree right now (§4). */
export const clear = (key: string | undefined) => `\x1b]508;${withKey("t=clear", key)}\x1b\\`

/** One of the terminal's messages (§5, §9.3). */
export type TerminalEvent =
  | { kind: "capabilities"; capabilities: Capabilities }
  /** `resync` means the terminal rejected an update, rather than a consumer starting to want trees (§5). */
  | { kind: "demand"; resync: boolean }
  | { kind: "idle" }
  | { kind: "action"; node: number; action: ActionDetail }

type Fields = Record<string, unknown>

const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null

const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined)

/** A whole number from 0. */
const integer = (value: unknown) => (Number.isInteger(value) && (value as number) >= 0 ? (value as number) : undefined)

const isActionName = (value: unknown): value is (typeof numericActions)[number] =>
  (numericActions as readonly unknown[]).includes(value)

function parseObject(text: string): Fields | undefined {
  try {
    const value: unknown = JSON.parse(text)
    return isFields(value) ? value : undefined
  } catch {
    return undefined
  }
}

/** Reads an action by name, with what goes with it (§9). */
function actionDetail(name: unknown, data: unknown): ActionDetail | undefined {
  const fields = isFields(data) ? data : {}
  if (name === "set_value") {
    // Half a surrogate pair isn't text.
    if (typeof fields.value === "string") return fields.value.isWellFormed() ? { name, value: fields.value } : undefined
    const num = number(fields.num)
    return num === undefined ? undefined : { name, num }
  }
  if (name === "set_selection") {
    const anchor = integer(fields.anchor)
    const focus = integer(fields.focus)
    return anchor === undefined || focus === undefined ? undefined : { name, selection: { anchor, focus } }
  }
  if (name === "custom") {
    const customId = integer(fields.customId)
    return !customId ? undefined : { name, customId }
  }
  return isActionName(name) && name !== "custom" ? { name } : undefined
}

/**
 * A message as escape sequences no longer than the terminal takes (§3.3), each with the session key. `group` is
 * different for each message.
 */
export function toSequences(params: string, json: string, group: number, { chunk, key }: Capabilities): string[] {
  const payload = Buffer.from(json).toString("base64").replace(/=+$/, "")
  const wrap = (extra: string, data: string) => `\x1b]508;${withKey(params, key)}${extra};${data}\x1b\\`
  if (wrap("", payload).length <= chunk) return [wrap("", payload)]
  const room = chunk - wrap(`:i=${group}:n=99999:m=1`, "").length
  return Array.from({ length: Math.ceil(payload.length / room) }, (_, n) => {
    const more = (n + 1) * room < payload.length
    return wrap(`:i=${group}:n=${n}${more ? ":m=1" : ""}`, payload.slice(n * room, (n + 1) * room))
  })
}

/** Reads a report on DEC private mode 2508: 1 and 2 mean the terminal speaks the protocol (§5). */
export function modeReport(sequence: string) {
  const match = /^\x1b\[\?2508;(\d+)\$y$/.exec(sequence)
  return match ? Number(match[1]) : undefined
}

export const isDeviceAttributes = (sequence: string) => /^\x1b\[\?[\d;]*c$/.test(sequence)

/** Whether a sequence is the protocol's, whatever revision it's from. */
export const isOwn = (sequence: string) =>
  modeReport(sequence) !== undefined || /^\x1b(?:\[\?508;[\d;]*y$|\]508;)/.test(sequence)

/** Reads one of the terminal's messages (§5, §9.3). */
export function fromSequence(sequence: string): TerminalEvent | undefined {
  if (sequence.startsWith("\x1b]508;")) return textAction(sequence)
  const match = /^\x1b\[\?508;([\d;]+)y$/.exec(sequence)
  if (!match) return undefined
  const [kind, ...p] = match[1]!.split(";").map(Number)
  if (kind === 1 && p.length >= 5) {
    const key = sessionKey(p.slice(5))
    return { kind: "capabilities", capabilities: { ...capabilities(p[1]!, p[2]!, p[3]!), ...(key && { key }) } }
  }
  if (kind === 2) return { kind: "demand", resync: p[0] === 1 }
  if (kind === 3) return { kind: "idle" }
  if (kind !== 4 || p.length < 3) return undefined
  const action = actionDetail(numericActions[p[2]! - 1], { customId: p[3] })
  const [high, low] = [p[0]!, p[1]!]
  // Each half of the id is 16 bits, and no node has the id 0.
  if (high > 0xffff || low > 0xffff || high + low === 0) return undefined
  return action && { kind: "action", node: high * 65536 + low, action }
}

/** Decodes base64, or returns undefined if it isn't that, or isn't text (§8.6). */
function decode(payload: string): string | undefined {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(payload)) return undefined
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(payload, "base64"))
  } catch {
    return undefined
  }
}

/** Reads a text action. It has to come in one piece, as every known terminal sends it. */
function textAction(sequence: string): TerminalEvent | undefined {
  const [, params = "", payload = ""] = /^\x1b\]508;([^;]*);?(.*?)(?:\x07|\x1b\\)$/s.exec(sequence) ?? []
  const pairs = new Map(params.split(":").map((pair) => [pair.split("=")[0], pair.split("=")[1]] as const))
  const id = pairs.get("node") ?? ""
  const node = /^\d+$/.test(id) ? Number(id) : 0
  const name = pairs.get("do")
  // Whether this is the first chunk and the last, and so all of them (§3.3).
  const whole = (pairs.get("n") ?? "0") === "0" && pairs.get("m") !== "1"
  if (pairs.get("t") !== "action" || !whole || node === 0 || node > 0xffffffff) return undefined
  if (name !== "set_value" && name !== "set_selection") return undefined
  const action = actionDetail(name, parseObject(decode(payload) ?? ""))
  return action && { kind: "action", node, action }
}

/** Finds CSI and OSC sequences in input that arrives in pieces. */
export class Scanner {
  /** The start of a sequence that the input hasn't finished yet. */
  #partial = ""

  /** The sequences that end in the input, and whether the input was nothing but whole ones of the protocol's. */
  scan(input: string) {
    const text = this.#partial + input
    const sequences: string[] = []
    // How far the new input is the protocol's own.
    let covered = this.#partial.length
    let at = 0
    this.#partial = ""
    while (true) {
      const next = text.slice(at).search(/\x1b[[\]]|\x1b$/)
      if (next < 0) break
      at += next
      const rest = text.slice(at)
      const whole = /^(?:\x1b\[[\x20-\x3f]*[^\x20-\x3f]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|\x1b(?=[^\\])))/.exec(rest)?.[0]
      if (!whole) {
        if (rest.length <= maxInbound) this.#partial = rest
        break
      }
      if (whole.endsWith("\x1b")) {
        // An escape cuts a sequence short, and may start the next.
        at += whole.length - 1
        continue
      }
      if (at === covered && isOwn(whole)) covered += whole.length
      at += whole.length
      sequences.push(whole)
    }
    return { sequences, own: input.length > 0 && covered === text.length }
  }
}
