import { lstat, readdir, readlink, realpath, stat } from "node:fs/promises"
import { createConnection, type Socket as NetSocket } from "node:net"
import { homedir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import type { Connection, Transport, TransportHandler } from "./transport.ts"
import { fromLine, hello, toLine, type Multiplexer } from "./wire.ts"

/** Names a socket of the terminal's that may be outside the directory. */
export const socketVariable = "OSC508_SOCKET"

/** How often to look for terminals that have started since (§10). */
const scanInterval = 5000

/** The longest wait before trying a terminal again that turned the program away. */
const maxRetry = 30_000

/** Past this much unread output a terminal has stopped reading, and is dropped. The next connection starts afresh. */
const maxQueued = 8 * 1024 * 1024

/** How long closing waits for what's queued to be written. */
const closeTimeout = 250

type Environment = Record<string, string | undefined>

/**
 * Finds every multiplexer the environment mentions. Which of them is innermost, and whether any is left over from
 * elsewhere, can't be told from here, so that's for the terminal to work out.
 */
export function multiplexers(env: Environment): Multiplexer[] {
  const found: Multiplexer[] = []
  if (env.ZELLIJ_PANE_ID)
    found.push({ kind: "zellij", server: env.ZELLIJ_SESSION_NAME ?? "", pane: env.ZELLIJ_PANE_ID })
  if (env.TMUX) found.push({ kind: "tmux", server: env.TMUX.split(",")[0]!, pane: env.TMUX_PANE ?? "" })
  return found
}

/** The directory terminals put their sockets in (§10), or undefined where there isn't one. */
export function socketDirectory(env: Environment, platform: NodeJS.Platform = process.platform) {
  if (platform === "win32") return undefined
  if (platform === "darwin") return join(env.HOME || homedir(), "Library/Application Support/osc508")
  if (env.XDG_RUNTIME_DIR) return join(env.XDG_RUNTIME_DIR, "osc508")
  return `/tmp/osc508-${process.getuid?.()}`
}

export interface SocketOptions {
  /** The program's display name. */
  name: string
  /** Where to look, and which pane the program is in. The process's environment, if left out. */
  env?: Environment
  /** Milliseconds between scans. */
  scanInterval?: number
}

/**
 * Carries messages as JSON lines over Unix sockets (§10), to every terminal that offers one. Each of them decides
 * whether it's showing the program's pane. It keeps looking for more for as long as it's open.
 */
export class Socket implements Transport {
  readonly #hello: string
  readonly #env: Environment
  readonly #interval: number
  readonly #open = new Map<string, NetSocket>()
  /** When each terminal that turned the program away can be tried again, and how long it waited for that. */
  readonly #refused = new Map<string, { wait: number; until: number }>()
  #handler?: TransportHandler
  #timer?: NodeJS.Timeout

  constructor(options: SocketOptions) {
    this.#env = options.env ?? process.env
    this.#interval = options.scanInterval ?? scanInterval
    this.#hello = hello(options.name, multiplexers(this.#env))
  }

  start(handler: TransportHandler) {
    if (this.#handler) return
    this.#handler = handler
    void this.#scan()
  }

  async #scan() {
    const paths = await this.#paths()
    if (!this.#handler) return
    for (const path of paths) {
      if (!this.#open.has(path) && (this.#refused.get(path)?.until ?? 0) <= Date.now()) this.#connect(path)
    }
    this.#timer = setTimeout(() => void this.#scan(), this.#interval)
    this.#timer.unref()
  }

  async #paths() {
    const directory = socketDirectory(this.#env)
    const names = directory && (await isPrivate(directory)) ? await readdir(directory).catch(() => []) : []
    const candidates = [
      ...names.filter((name) => name.endsWith(".sock") || name === "socket").map((name) => join(directory!, name)),
      ...(this.#env[socketVariable] ? [this.#env[socketVariable]] : []),
    ]
    // Drafts up to 0.3.2 had one well-known path, "socket", which can be a link to a socket that's also found directly.
    const real = await Promise.all(candidates.map((path) => socketPath(path)))
    const own = await Promise.all(real.map(async (path) => (path && (await isPrivate(dirname(path))) ? [path] : [])))
    return new Set(own.flat())
  }

  #connect(path: string) {
    const socket = createConnection(path)
    this.#open.set(path, socket)
    socket.unref()
    socket.setEncoding("utf8")
    const connection: Connection = {
      send: (message) => {
        if (socket.destroyed || socket.writableEnded) return false
        if (socket.writableLength > maxQueued) {
          socket.destroy()
          return false
        }
        socket.write(`${toLine(message)}\n`)
        return true
      },
      // Nothing of the terminal's can reach another program through a socket.
      drain: () => Promise.resolve(),
    }
    let connected = false
    let accepted = false
    let partial = ""
    socket.on("connect", () => {
      if (!this.#handler) return
      connected = true
      socket.write(`${this.#hello}\n`)
      this.#handler.connected(connection)
    })
    socket.on("data", (data) => {
      const lines = (partial + data).split("\n")
      partial = lines.pop()!
      if (partial.length > 1024 * 1024) socket.destroy()
      for (const line of lines) {
        const event = fromLine(line)
        if (!event) continue
        accepted ||= event.kind === "capabilities"
        this.#handler?.received(connection, event)
      }
    })
    socket.on("error", () => {}) // "close" follows
    socket.on("close", () => {
      this.#open.delete(path)
      // A terminal that answered is worth coming straight back to. One that turned the program away is asked less often.
      const wait = accepted ? 0 : Math.min((this.#refused.get(path)?.wait ?? this.#interval / 2) * 2, maxRetry)
      this.#refused.set(path, { wait, until: Date.now() + wait })
      if (connected) this.#handler?.disconnected(connection)
    })
  }

  async close() {
    this.#handler = undefined
    clearTimeout(this.#timer)
    await Promise.all(
      [...this.#open.values()].map((socket) => {
        const written = Promise.withResolvers<void>()
        const timer = setTimeout(written.resolve, closeTimeout)
        if (socket.connecting) written.resolve()
        if (!socket.connecting) socket.end(() => written.resolve())
        return written.promise.then(() => {
          clearTimeout(timer)
          socket.destroy()
        })
      }),
    )
  }
}

/** Where a socket really is, following links. Bun's realpath refuses sockets. */
async function socketPath(path: string, links = 8): Promise<string | undefined> {
  const info = await lstat(path).catch(() => undefined)
  if (info?.isSymbolicLink() && links > 0)
    return readlink(path).then(
      (target) => socketPath(resolve(dirname(path), target), links - 1),
      () => undefined,
    )
  if (!info?.isSocket()) return undefined
  return realpath(dirname(path)).then(
    (directory) => join(directory, basename(path)),
    () => undefined,
  )
}

/** Whether only this user can put a socket in the directory, so that no one else can be sent a tree. */
async function isPrivate(directory: string) {
  const info = await stat(directory).catch(() => undefined)
  return info !== undefined && info.uid === process.getuid?.() && (info.mode & 0o022) === 0
}
