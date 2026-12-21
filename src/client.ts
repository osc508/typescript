import type { Action, Tree } from "./element.ts"
import { changes, Compiler, encode, encodeAnnouncement, fullUpdate, type Compiled, type Problem } from "./node.ts"
import {
  minimumCapabilities,
  type Capabilities,
  type Connection,
  type TerminalEvent,
  type Transport,
} from "./transport.ts"

/**
 * How many times a terminal can lose its place among incremental updates before the rest of the session is full ones
 * (§8.4).
 */
const resyncsBeforeFull = 3

export interface Options {
  /** The program's display name. */
  name: string
  transport: Transport
  /** Called when a terminal starts wanting trees, or needs a whole one again. Draw a frame and publish its tree. */
  onDemand?: () => void
  /** Called when a consumer acts on an element. Without it, terminals aren't told that actions are welcome. */
  onAction?: (action: Action) => void
}

interface Session {
  limits: Capabilities
  wanted: boolean
  /** The tree the terminal has, or undefined if it needs a full one. */
  sent?: Compiled
  seq: number
  /** Incremental updates since the last full one. */
  sinceFull: number
  resyncs: number
}

const newSession = (): Session => ({ limits: minimumCapabilities, wanted: false, seq: 0, sinceFull: 0, resyncs: 0 })

/** A program's side of the protocol. Several terminals can read the same tree, each in a session of its own. */
export class Client {
  readonly #options: Options
  readonly #sessions = new Map<Connection, Session>()
  readonly #compiler = new Compiler()
  #suspended = false
  #closed = false

  constructor(options: Options) {
    this.#options = options
  }

  /** Begins looking for a terminal. */
  start() {
    this.#options.transport.start({
      connected: (connection) => {
        if (this.#closed) return
        this.#sessions.set(connection, newSession())
        if (!this.#suspended) this.#enable(connection)
      },
      received: (connection, event) => this.#received(connection, event),
      disconnected: (connection) => void this.#sessions.delete(connection),
    })
  }

  /** Whether anything is reading trees. It's cheap, so check it before building one. */
  get wanted() {
    for (const session of this.#sessions.values()) if (session.wanted) return true
    return false
  }

  /**
   * Sends what has changed since the last tree. It does nothing if nothing has, or if no one wants trees. A result
   * means the tree couldn't be sent.
   */
  publish(tree: Tree): Problem | undefined {
    if (!this.wanted) return undefined
    const next = this.#compiler.compile(tree)
    if (typeof next === "string") return next
    let problem: Problem | undefined
    for (const [connection, session] of this.#sessions)
      if (session.wanted) problem = this.#send(connection, session, next) ?? problem
    return problem
  }

  #send(connection: Connection, session: Session, next: Compiled): Problem | undefined {
    if (next.nodes.size > session.limits.nodes) return "too-many-nodes"
    const diff = session.sent && changes(session.sent, next, session.seq + 1)
    if (session.sent && !diff) return undefined
    const update =
      diff && session.resyncs < resyncsBeforeFull && diff.nodes.length < next.nodes.size
        ? diff
        : fullUpdate(next, this.#options.name, session.seq + 1)
    const json = encode(update)
    if (Buffer.byteLength(json) > session.limits.message) return "too-large"
    const full = update.full ?? false
    if (!connection.send({ kind: "update", json, full })) return undefined
    session.seq += 1
    session.sent = next
    session.sinceFull = full ? 0 : session.sinceFull + 1
    return undefined
  }

  /**
   * Asks for something to be said that isn't on screen as an element, such as "Copied to clipboard". Where it is on
   * screen, use a `status` element.
   */
  announce(text: string, priority: "polite" | "assertive" = "polite") {
    const json = encodeAnnouncement(text, priority)
    for (const [connection, session] of this.#sessions) if (session.wanted) connection.send({ kind: "announce", json })
  }

  /**
   * Ends the session before the program hands the terminal to another, such as an editor, or stops itself (§6.4). Wait
   * for it before letting go of the terminal's input, so that nothing meant for this program reaches the next.
   */
  async suspend() {
    if (this.#suspended || this.#closed) return
    this.#suspended = true
    await this.#disable()
  }

  /** Starts a session again after {@link suspend}. */
  resume() {
    if (!this.#suspended || this.#closed) return
    this.#suspended = false
    for (const connection of this.#sessions.keys()) this.#enable(connection)
  }

  /** Ends the session. Wait for it before letting go of the terminal's input. */
  async close() {
    if (this.#closed) return
    this.#closed = true
    if (!this.#suspended) await this.#disable()
    this.#sessions.clear()
    await this.#options.transport.close()
  }

  #enable(connection: Connection) {
    connection.send({ kind: "enable", actions: this.#options.onAction !== undefined })
  }

  async #disable() {
    const connections = [...this.#sessions.keys()]
    for (const connection of connections) {
      this.#sessions.set(connection, newSession())
      connection.send({ kind: "disable" })
    }
    await Promise.all(connections.map((connection) => connection.drain()))
  }

  #received(connection: Connection, event: TerminalEvent) {
    const session = this.#sessions.get(connection)
    if (!session || this.#closed || this.#suspended) return
    switch (event.kind) {
      case "capabilities":
        session.limits = event.capabilities
        return
      case "demand":
        // Only a terminal that rejected an incremental update counts against them, not a consumer attaching (§8.4).
        if (event.resync && session.wanted && session.sinceFull > 0) session.resyncs += 1
        session.sent = undefined
        session.wanted = true
        this.#options.onDemand?.()
        return
      case "idle":
        session.wanted = false
        session.sent = undefined
        return
      case "action": {
        // Terminals aren't meant to send actions the element didn't list, so one that does isn't listened to.
        const placed = session.sent?.placed.get(event.node)
        const listed =
          event.action.name === "custom" ? placed?.custom.has(event.action.id) : placed?.actions.has(event.action.name)
        if (placed && listed) this.#options.onAction?.({ key: placed.key, ...event.action })
      }
    }
  }
}
