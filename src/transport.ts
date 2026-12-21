import type { ActionDetail } from "./element.ts"

/** The protocol version this library speaks. */
export const version = 1

/** What the terminal can take (§5.1). */
export interface Capabilities {
  version: number
  /** The largest single escape sequence, in bytes. */
  chunk: number
  /** The largest message, in bytes of JSON. */
  message: number
  /** The most nodes in a tree. */
  nodes: number
  /** The sum of the flags in §5.1. */
  flags: number
}

/** What every terminal has to accept. */
export const minimumCapabilities: Capabilities = {
  version: 1,
  chunk: 4 * 1024,
  message: 256 * 1024,
  nodes: 2000,
  flags: 0,
}

/** Converts the numbers on the wire, keeping the minimum for anything the terminal sent less of. */
export function capabilities(v: number, chunkKiB: number, messageKiB: number, nodes: number, flags: number) {
  return {
    version: Math.max(minimumCapabilities.version, v),
    chunk: Math.max(minimumCapabilities.chunk, chunkKiB * 1024),
    message: Math.max(minimumCapabilities.message, messageKiB * 1024),
    nodes: Math.max(minimumCapabilities.nodes, nodes),
    flags,
  }
}

/** Something for the terminal (§4). `json` is a payload, which is always an object. */
export type Message =
  | { kind: "enable"; actions: boolean }
  | { kind: "disable" }
  | { kind: "clear" }
  | { kind: "update"; json: string; full: boolean }
  | { kind: "announce"; json: string }

/** Something from the terminal (§5). */
export type TerminalEvent =
  | { kind: "capabilities"; capabilities: Capabilities }
  /** `resync` means the terminal rejected an update, rather than a consumer starting to want trees (§5). */
  | { kind: "demand"; resync: boolean }
  | { kind: "idle" }
  | { kind: "action"; node: number; action: ActionDetail }

/** One terminal that speaks the protocol. */
export interface Connection {
  /** Passes on a message without waiting for the terminal. False means the connection has gone, or is about to. */
  send(message: Message): boolean
  /** Resolves once everything the terminal sent before a `disable` has been read, or it's taken too long (§6.6). */
  drain(): Promise<void>
}

export interface TransportHandler {
  connected(connection: Connection): void
  received(connection: Connection, event: TerminalEvent): void
  disconnected(connection: Connection): void
}

/** Finds terminals. A client calls its methods; programs only construct one. */
export interface Transport {
  start(handler: TransportHandler): void
  /** Sends what's waiting and stops. Nothing is passed to the handler once it's been called. */
  close(): Promise<void>
}
