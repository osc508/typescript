import type { Action, Priority, Tree } from "./element.ts"
import {
  changes,
  Compiler,
  encode,
  encodeAnnouncement,
  fullUpdate,
  offers,
  TreeError,
  typed,
  type Compiled,
} from "./node.ts"
import {
  clear,
  disable,
  enable,
  fence,
  fromSequence,
  isDeviceAttributes,
  minimumCapabilities,
  modeReport,
  query,
  Scanner,
  toSequences,
} from "./wire.ts"

/**
 * How many times the terminal can lose its place among incremental updates before the rest of the session is full ones
 * (§8.4).
 */
const resyncsBeforeFull = 3

/** How long to wait for the terminal to answer the fence sent when a session ends, in milliseconds (§6.6). */
const drainTimeout = 1000

export interface Options {
  /** The program's display name. */
  name: string
  /**
   * Writes to the terminal. Each call is one or more whole sequences, at most 4 KiB unless the terminal takes more, and
   * has to stay whole among the program's own output. Other output can go between calls.
   */
  write: (data: string) => void
  /**
   * Called when the terminal starts wanting trees, or needs a whole one again. Draw a frame and publish its tree. It's
   * called from {@link Client.feed}.
   */
  onDemand?: () => void
  /**
   * Called when a consumer acts on an element, from {@link Client.feed}. Without it, the terminal isn't told that
   * actions are welcome. Elements can have code of their own for it, which {@link Client.handle} runs.
   */
  onAction?: (action: Action) => void
  /**
   * OSC sequences in the program's input reach {@link Client.feed}, and its own input parser doesn't take them for
   * typing. If not, text actions aren't asked for (§9.3).
   */
  textActions?: boolean
  /**
   * For frameworks that ask for device attributes themselves, and would take an answer meant for this: writes `query`,
   * which may be empty, followed by the framework's own device attributes request, and resolves once the terminal has
   * answered it. Answers to `query` come first, as terminals answer in order (§6.1, §6.6). With the OpenTUI patch, this
   * is `renderer.fenceTerminal`.
   */
  fence?: (query: string) => Promise<unknown>
}

/** A program's side of a session. */
export class Client {
  readonly #options: Options
  readonly #compiler = new Compiler()
  /** What the terminal has said about the protocol. */
  #support: "not-asked" | "asked" | "yes" | "no" = "not-asked"
  /** Whether the terminal only seemed to say no, by answering a fence first. */
  #assumed = false
  /** What to call for each answer to a fence that's still to come, oldest first. */
  #fences: (() => void)[] = []
  /** The same fences, and the framework's own. */
  readonly #unanswered = new Set<Promise<void>>()
  readonly #scanner = new Scanner()
  #suspended = false
  #closed = false
  #limits = minimumCapabilities
  #wanted = false
  /** The tree the terminal has, or undefined if it needs a full one. */
  #sent?: Compiled
  /** The newest tree that the program has published, even if the terminal needs a full one, or it changed nothing. */
  #latest?: Compiled
  /** Whether the terminal may have a tree, even if it needs a full one. */
  #shown = false
  #seq = 0
  /** The last message's (§3.3). */
  #group = 0
  /** Incremental updates since the last full one. */
  #sinceFull = 0
  #resyncs = 0

  constructor(options: Options) {
    this.#options = options
  }

  /**
   * Asks the terminal whether it supports the protocol. The answer comes in through {@link feed}, and starts the
   * session.
   */
  start() {
    if (this.#support !== "not-asked" || this.#closed) return
    this.#support = "asked"
    void this.#fence(query).then(() => this.#decide("no"))
  }

  /**
   * Takes the program's input, which can be split anywhere, and looks for the terminal's messages in it. It returns
   * whether the input was nothing but whole messages of the protocol's, so that a program that passes one sequence at a
   * time can drop those. Others are safe to skip.
   */
  feed(input: string): boolean {
    const { sequences, own } = this.#scanner.scan(input)
    for (const sequence of sequences) this.#receive(sequence)
    return own
  }

  #receive(sequence: string) {
    if (isDeviceAttributes(sequence)) {
      // With a fence, the framework says when its own request has been answered.
      if (this.#options.fence) return
      this.#fences.shift()?.()
      if (this.#support === "asked") this.#assumed = true
      this.#decide("no")
      return
    }
    const report = modeReport(sequence)
    if (report !== undefined) {
      const supported = report === 1 || report === 2
      if (supported && this.#support === "no" && this.#assumed) {
        // The answer that seemed to mean no was to someone else's question, so the one to this client's is to come.
        this.#support = "asked"
        if (!this.#options.fence) void this.#expect()
      }
      this.#assumed = false
      return this.#decide(supported ? "yes" : "no")
    }
    if (this.#support !== "yes" || this.#closed || this.#suspended) return
    const event = fromSequence(sequence)
    switch (event?.kind) {
      case "capabilities":
        this.#limits = event.capabilities
        return
      case "demand":
        // Only a terminal that rejected an incremental update counts against them, not a consumer attaching (§8.4).
        if (event.resync && this.#wanted && this.#sinceFull > 0) this.#resyncs += 1
        // The terminal can ask again about the same one, which counts once.
        this.#sinceFull = 0
        this.#sent = undefined
        this.#wanted = true
        this.#options.onDemand?.()
        return
      case "idle":
        this.#wanted = false
        this.#sent = undefined
        this.#latest = undefined
        return
      case "action": {
        // Terminals aren't meant to send actions the element didn't list, so one that does isn't listened to.
        const { node, action } = event
        const placed = this.#sent?.placed.get(node)
        if (!placed || !offers(placed, action)) return
        if (action.name === "set_value" && action.value !== undefined) action.value = typed(action.value, placed.lines)
        this.#options.onAction?.({ key: placed.key, ...action })
      }
    }
  }

  /**
   * Runs the `onAction` of the element that an action is for. Call it from {@link Options.onAction}, right away or once
   * the program is ready for it:
   *
   * ```ts
   * onAction: (action) => queueMicrotask(() => client.handle(action)),
   * ```
   *
   * It goes by the newest tree, so an action that has waited does nothing if the element is gone by then, or doesn't list
   * the action any more. It returns whether there was something to run.
   */
  handle(action: Action): boolean {
    const id = this.#latest?.ids.get(action.key)
    const placed = id === undefined ? undefined : this.#latest?.placed.get(id)
    if (!placed?.onAction || !offers(placed, action)) return false
    placed.onAction(action)
    return true
  }

  /** Takes the answer to the query, and starts the session if it's yes. */
  #decide(answer: "yes" | "no") {
    if (this.#support !== "asked") return
    this.#support = answer
    if (answer === "yes" && !this.#suspended && !this.#closed) this.#enable()
  }

  /** Whether the terminal supports the protocol, or undefined if it hasn't answered yet. */
  get supported(): boolean | undefined {
    return this.#support === "yes" ? true : this.#support === "no" ? false : undefined
  }

  /** Whether anything is reading trees. It's cheap, so check it before building one. */
  get wanted(): boolean {
    return this.#wanted
  }

  /**
   * Sends what has changed since the last tree. It does nothing if nothing has, or if no one wants trees.
   *
   * If the tree can't be sent, it returns the reason, and the terminal still has the last one that could. It doesn't
   * throw it, because that would stop the program only for the people whose assistive technology reads the tree.
   */
  publish(tree: Tree): TreeError | undefined {
    if (!this.#wanted) return
    try {
      this.#publish(tree)
    } catch (error) {
      if (error instanceof TreeError) return error
      throw error
    }
  }

  #publish(tree: Tree) {
    const next = this.#compiler.compile(tree, this.#limits.nodes)
    const diff = this.#sent && changes(this.#sent, next, this.#seq + 1)
    // The code that runs on an action can be new even if nothing that's sent is.
    if (this.#sent && !diff) {
      this.#latest = next
      return
    }
    const update =
      diff && this.#resyncs < resyncsBeforeFull && diff.nodes.length < next.nodes.size
        ? diff
        : fullUpdate(next, this.#options.name, this.#seq + 1)
    const json = encode(update)
    if (Buffer.byteLength(json) > this.#limits.message) throw new TreeError("too-large")
    this.#send(update.full ? "t=update:f=1" : "t=update", json)
    this.#seq += 1
    this.#sent = next
    this.#latest = next
    this.#shown = true
    this.#sinceFull = update.full ? 0 : this.#sinceFull + 1
  }

  /**
   * Says that there's no tree right now, such as on a screen the program can't describe yet (§4). Consumers go back to
   * the terminal's text, and the session goes on, so publish a tree again when there is one. It does nothing if the
   * terminal has no tree, or if no one wants trees.
   */
  clear() {
    if (!this.#wanted || !this.#shown) return
    this.#options.write(clear(this.#limits.key))
    this.#sent = undefined
    this.#latest = undefined
    this.#shown = false
    this.#sinceFull = 0
  }

  /**
   * Asks for something to be said that isn't on screen as an element, such as "Copied to clipboard" (§4). Where it is
   * on screen, use a `status` element. It does nothing if no one wants trees.
   */
  announce(text: string, priority: Priority = "polite") {
    if (this.#wanted) this.#send("t=announce", encodeAnnouncement(text, priority))
  }

  #send(params: string, json: string) {
    this.#group = (this.#group + 1) % 0x80000000
    for (const sequence of toSequences(params, json, this.#group, this.#limits)) this.#options.write(sequence)
  }

  /**
   * Ends the session before the program hands the terminal to another, such as an editor, or stops itself (§6.4). It
   * resolves once the terminal has sent its last messages for the session, or after a second, so keep passing input to
   * {@link feed} until it does (§6.6).
   */
  async suspend() {
    const running = !this.#suspended && !this.#closed
    this.#suspended = true
    if (running) this.#end()
    await this.#drain()
  }

  /** Starts a session again after {@link suspend}. */
  resume() {
    if (!this.#suspended || this.#closed) return
    this.#suspended = false
    if (this.#support === "yes") this.#enable()
  }

  /**
   * Ends the session. Like {@link suspend}, it waits up to a second for the terminal's last messages, so keep passing
   * input to {@link feed} until it resolves (§6.6).
   */
  async close() {
    const running = !this.#suspended && !this.#closed
    this.#closed = true
    if (running) this.#end()
    await this.#drain()
  }

  /**
   * Whether the terminal has answered everything it was asked. After {@link suspend} or {@link close}, that means that
   * nothing it sent can reach whatever reads the terminal next.
   */
  get drained(): boolean {
    return this.#options.fence ? this.#unanswered.size === 0 : this.#fences.length === 0
  }

  #enable() {
    const actions = this.#options.onAction !== undefined
    this.#options.write(enable(actions, actions && this.#options.textActions === true))
  }

  /** Resets the mode, and forgets the session, because the terminal does too. */
  #end() {
    this.#wanted = false
    this.#sent = undefined
    this.#latest = undefined
    this.#shown = false
    this.#limits = minimumCapabilities
    this.#sinceFull = 0
    this.#resyncs = 0
    if (this.#support !== "yes") return
    this.#options.write(disable)
    void this.#fence("")
  }

  /** Asks `question` and then something that every terminal answers. Resolves once it has. */
  #fence(question: string): Promise<void> {
    if (this.#options.fence) return this.#track(this.#options.fence(question))
    const answered = this.#expect()
    this.#options.write(question + fence)
    return answered
  }

  /** Resolves on the first answer to a fence that isn't an earlier one's. */
  #expect(): Promise<void> {
    return this.#track(new Promise<void>((resolve) => this.#fences.push(resolve)))
  }

  #track(answer: Promise<unknown>): Promise<void> {
    const forget = () => void this.#unanswered.delete(answered)
    const answered: Promise<void> = answer.then(forget, forget)
    this.#unanswered.add(answered)
    return answered
  }

  /**
   * Waits until the terminal has answered every fence, and so has sent everything it's going to send, so that none of it
   * reaches whatever reads the terminal next (§6.6).
   */
  async #drain() {
    if (this.#unanswered.size === 0) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise((resolve) => (timer = setTimeout(resolve, drainTimeout)))
    await Promise.race([Promise.all(this.#unanswered), timeout])
    clearTimeout(timer)
    this.#unanswered.clear()
    this.#fences = []
  }
}
