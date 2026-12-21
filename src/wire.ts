import { numericActions, type ActionDetail } from "./element.ts"
import { capabilities, version, type Message, type TerminalEvent } from "./transport.ts"

type Fields = Record<string, unknown>

const isFields = (value: unknown): value is Fields => typeof value === "object" && value !== null

const number = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined)

const isActionName = (value: unknown): value is (typeof numericActions)[number] =>
  (numericActions as readonly unknown[]).includes(value)

export function parseObject(text: string): Fields | undefined {
  try {
    const value: unknown = JSON.parse(text)
    return isFields(value) ? value : undefined
  } catch {
    return undefined
  }
}

/** Reads an action by name, with what goes with it (§9). */
export function actionDetail(name: unknown, data: unknown): ActionDetail | undefined {
  const fields = isFields(data) ? data : {}
  if (name === "set_value") {
    if (typeof fields.value === "string") return { name, value: fields.value }
    const num = number(fields.num)
    return num === undefined ? undefined : { name, num }
  }
  if (name === "set_selection") {
    const anchor = number(fields.anchor)
    const focus = number(fields.focus)
    return anchor === undefined || focus === undefined ? undefined : { name, selection: { anchor, focus } }
  }
  if (name === "custom") {
    const id = number(fields.id)
    return id === undefined ? undefined : { name, id }
  }
  return isActionName(name) && name !== "custom" ? { name } : undefined
}

export interface Multiplexer {
  /** The multiplexer, such as "zellij" or "tmux". */
  kind: string
  /** The session for zellij, and the server's socket for tmux. */
  server: string
  pane: string
}

export function hello(name: string, mux: readonly Multiplexer[]) {
  return JSON.stringify({ t: "hello", v: version, name, pid: process.pid, ...(mux.length > 0 && { mux }) })
}

/** A message as a line of JSON for a socket (§10), without its newline. */
export function toLine(message: Message) {
  switch (message.kind) {
    case "enable":
      return JSON.stringify({ t: "enable", trees: true, actions: message.actions, text_actions: message.actions })
    case "disable":
    case "clear":
      return JSON.stringify({ t: message.kind })
    case "update":
    case "announce":
      return `{"t":"${message.kind}",${message.json.slice(1)}`
  }
}

export function fromLine(line: string): TerminalEvent | undefined {
  const fields = parseObject(line)
  switch (fields?.t) {
    case "caps": {
      const [v, chunk, msg, nodes, flags] = ["v", "chunk", "msg", "nodes", "flags"].map(
        (key) => number(fields[key]) ?? 0,
      )
      return { kind: "capabilities", capabilities: capabilities(v!, chunk!, msg!, nodes!, flags!) }
    }
    case "demand":
      return { kind: "demand", resync: fields.reason === 1 }
    case "idle":
      return { kind: "idle" }
    case "action": {
      const node = number(fields.node)
      const action = actionDetail(fields.do, fields.data)
      return node === undefined || !action ? undefined : { kind: "action", node, action }
    }
  }
  return undefined // from a later revision
}

/** A message as escape sequences no longer than `chunk` bytes (§3.3). `group` is different for each message. */
export function toSequences(message: Message, group: number, chunk: number, textActions: boolean): string[] {
  switch (message.kind) {
    case "enable":
      // The action modes are reset by the first, so they come after it.
      return [
        "\x1b[?2508h" + (message.actions ? "\x1b[?2509h" : "") + (message.actions && textActions ? "\x1b[?2510h" : ""),
      ]
    case "disable":
      return ["\x1b[?2508l"]
    case "clear":
      return ["\x1b]508;t=clear\x1b\\"]
  }
  const params = `t=${message.kind}${message.kind === "update" && message.full ? ":f=1" : ""}`
  const payload = Buffer.from(message.json).toString("base64").replace(/=+$/, "")
  const wrap = (extra: string, data: string) => `\x1b]508;${params}${extra};${data}\x1b\\`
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

/** Reads one of the terminal's messages (§5, §9.3). */
export function fromSequence(sequence: string): TerminalEvent | undefined {
  if (sequence.startsWith("\x1b]508;")) return textAction(sequence)
  const match = /^\x1b\[\?508;([\d;]+)y$/.exec(sequence)
  if (!match) return undefined
  const [kind, ...p] = match[1]!.split(";").map(Number)
  if (kind === 1 && p.length >= 5)
    return { kind: "capabilities", capabilities: capabilities(p[0]!, p[1]!, p[2]!, p[3]!, p[4]!) }
  if (kind === 2) return { kind: "demand", resync: p[0] === 1 }
  if (kind === 3) return { kind: "idle" }
  if (kind !== 4 || p.length < 3) return undefined
  const action = actionDetail(numericActions[p[2]! - 1], { id: p[3] })
  return action && { kind: "action", node: p[0]! * 65536 + p[1]!, action }
}

function textAction(sequence: string): TerminalEvent | undefined {
  const [params = "", payload = ""] = sequence
    .slice("\x1b]508;".length)
    .replace(/(\x07|\x1b\\)$/, "")
    .split(";")
  const pairs = new Map(params.split(":").map((pair) => [pair.split("=")[0], pair.split("=")[1]] as const))
  const node = Number(pairs.get("node"))
  const name = pairs.get("do")
  if (pairs.get("t") !== "action" || !(node > 0) || (name !== "set_value" && name !== "set_selection")) return undefined
  const action = actionDetail(name, parseObject(Buffer.from(payload, "base64").toString()))
  return action && { kind: "action", node, action }
}
