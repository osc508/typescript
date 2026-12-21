import type { Connection, Message, Transport, TransportHandler } from "./transport.ts"
import { minimumCapabilities } from "./transport.ts"
import { fromSequence, isDeviceAttributes, modeReport, toSequences } from "./wire.ts"

/** Asks whether the terminal supports OSC 508 (§6.1). */
export const query = "\x1b[?2508$p"

/** A question every terminal answers, so that no answer to the one before it means no. */
const deviceAttributes = "\x1b[c"

/** The longest input sequence worth keeping: a set_value with the longest value there can be, escaped and in base64. */
const maxInbound = (6 * 16 * 1024 * 4) / 3 + 256

export interface InBandOptions {
  /**
   * Writes to the terminal. Each call is one or more whole sequences, at most 4 KiB unless the terminal takes more, and
   * has to stay whole among the program's own output. Other output can go between calls.
   */
  write: (data: string) => void
  /**
   * The program's input parser keeps OSC sequences whole and doesn't take them for keystrokes. If not, text actions
   * aren't asked for (§9.3).
   */
  textActions?: boolean
  /**
   * The program's framework asks for device attributes itself and would take an answer meant for this. Support is then
   * decided by the timeout alone, and draining ends with the answer to another {@link query}, which comes in order too.
   */
  skipDeviceAttributes?: boolean
  /**
   * For frameworks that ask for device attributes themselves: writes `query` (which may be empty) followed by the
   * framework's own device attributes request, and resolves once the terminal has answered it. Answers to `query` come
   * first, as terminals answer in order, so this is the fence of §6.1 and §6.6 without the framework taking the
   * answer meant for it. Takes the place of `write` for queries, and of {@link skipDeviceAttributes}.
   */
  fence?: (query: string) => Promise<unknown>
  /** How long to wait for an answer, in milliseconds. A second, if left out. */
  timeout?: number
}

/**
 * Carries messages as escape sequences on the terminal the program is drawing to (§3). The program owns the terminal's
 * input, so it passes what it reads to {@link feed}, or to {@link receive} if it already has whole sequences.
 */
export class InBand implements Transport {
  readonly #options: InBandOptions
  #state: "new" | "asked" | "supported" | "unsupported" | "closed" = "new"
  #handler?: TransportHandler
  #chunk = minimumCapabilities.chunk
  #group = 0
  #decided = Promise.withResolvers<boolean>()
  #draining?: () => void
  #partial = ""

  readonly #connection: Connection = {
    send: (message) => this.#send(message),
    drain: () => this.#drain(),
  }

  constructor(options: InBandOptions) {
    this.#options = options
  }

  /** Whether the terminal said yes. No answer in time means no. */
  get supported() {
    return this.#decided.promise
  }

  get #timeout() {
    return this.#options.timeout ?? 1000
  }

  start(handler: TransportHandler) {
    if (this.#state !== "new") return
    this.#handler = handler
    this.#state = "asked"
    setTimeout(() => this.#refuse(), this.#timeout).unref()
    if (this.#options.fence) void this.#options.fence(query).then(() => this.#refuse())
    else this.#options.write(query + (this.#options.skipDeviceAttributes ? "" : deviceAttributes))
  }

  #refuse() {
    if (this.#state !== "asked") return
    this.#state = "unsupported"
    this.#decided.resolve(false)
  }

  /** Looks for the terminal's messages in the program's input, which can be split anywhere. */
  feed(input: string) {
    this.#partial += input
    while (true) {
      const start = this.#partial.search(/\x1b[[\]]|\x1b$/)
      if (start < 0) {
        this.#partial = ""
        return
      }
      const rest = this.#partial.slice(start)
      const whole = /^(?:\x1b\[[\x20-\x3f]*[^\x20-\x3f]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|\x1b(?=[^\\])))/.exec(
        rest,
      )?.[0]
      if (!whole) {
        this.#partial = rest.length > maxInbound ? "" : rest
        return
      }
      // An escape cuts a sequence short and may start the next.
      this.#partial = rest.slice(whole.length > 1 && whole.endsWith("\x1b") ? whole.length - 1 : whole.length)
      this.receive(whole)
    }
  }

  /** Takes one whole sequence, and reports whether it was this protocol's, so the program can drop it. */
  receive(sequence: string): boolean {
    const report = modeReport(sequence)
    if (report !== undefined) {
      if (this.#state === "asked") {
        const yes = report === 1 || report === 2
        if (!yes) this.#refuse()
        if (yes) {
          this.#state = "supported"
          this.#decided.resolve(true)
          this.#handler?.connected(this.#connection)
        }
        return true
      }
      if (this.#options.skipDeviceAttributes && !this.#options.fence) this.#draining?.()
      return true
    }
    if (isDeviceAttributes(sequence)) {
      this.#refuse()
      if (!this.#options.skipDeviceAttributes && !this.#options.fence) this.#draining?.()
      return false
    }
    const event = fromSequence(sequence)
    if (!event) return /^\x1b(?:\[\?508;[\d;]*y$|\]508;)/.test(sequence)
    if (this.#state !== "supported") return true
    if (event.kind === "capabilities") this.#chunk = event.capabilities.chunk
    this.#handler?.received(this.#connection, event)
    return true
  }

  #send(message: Message) {
    if (this.#state !== "supported") return false
    this.#group = (this.#group + 1) % 0x80000000
    for (const sequence of toSequences(message, this.#group, this.#chunk, this.#options.textActions ?? false))
      this.#options.write(sequence)
    return true
  }

  #drain() {
    if (this.#state !== "supported") return Promise.resolve()
    const done = Promise.withResolvers<void>()
    const timer = setTimeout(done.resolve, this.#timeout)
    this.#draining = () => {
      clearTimeout(timer)
      this.#draining = undefined
      done.resolve()
    }
    if (this.#options.fence) void this.#options.fence("").then(() => this.#draining?.())
    else this.#options.write(this.#options.skipDeviceAttributes ? query : deviceAttributes)
    return done.promise
  }

  /** Waits for the answer to the query if it's still on its way, so that it doesn't reach the next program. */
  async close() {
    if (this.#state === "asked") await this.supported
    this.#state = "closed"
  }
}
