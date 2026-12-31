import { numericActions, type ActionName, type Bounds, type Element, type Presentation, type Priority, type Region } from "./element.ts"
import { formatNode, type FormattedNode } from "./format.ts"
import { fence, query, Scanner } from "./wire.ts"

/** An element as the terminal knows it: with an `id` in place of its key. Relationships are ids too. */
export interface TestNode extends Omit<
  Element,
  "key" | "protected" | "children" | "labelledBy" | "describedBy" | "controls" | "activeDescendant"
> {
  id: number
  labelledBy?: readonly number[]
  describedBy?: readonly number[]
  controls?: readonly number[]
  activeDescendant?: number
  children: readonly TestNode[]
}

export interface TestTerminalOptions {
  /** Takes what the terminal sends to the program, such as `(data) => stdin.write(data)`. */
  send: (data: string) => void
  /** `false` for a terminal that doesn't know the protocol. */
  supported?: boolean
  /** `false` for a terminal that no screen reader is reading. See {@link TestTerminal.demand}. */
  demand?: boolean
}

export interface TestAnnouncement {
  text: string
  priority: Priority
}

interface Update {
  seq: number
  full?: boolean
  root?: number
  focus?: number
  region?: Region | null
  presentation?: Presentation
  nodes?: WireNode[]
}

type WireNode = Omit<FormattedNode, "bounds"> & {
  id: number
  children?: number[]
  bounds?: [number, number, number, number]
  labelled_by?: number[]
  described_by?: number[]
  controls?: number[]
  active_descendant?: number
}

/** Not a real one, so it's no secret. */
const sessionKey = [1, 2, 3]

/**
 * A pretend terminal with a screen reader attached, for testing a program from its output and input alone. Pass it
 * everything the program writes, and pass the program everything it sends:
 *
 * ```ts
 * const terminal = new TestTerminal({ send: (data) => stdin.write(data) })
 * stdout.on("data", (data) => terminal.write(data))
 * ```
 *
 * It answers the program's questions, and keeps the tree that the program has sent. It answers after the program's own
 * code has run, as a terminal would, so wait for the program before looking at the tree.
 */
export class TestTerminal {
  readonly #options: TestTerminalOptions
  readonly #scanner = new Scanner()
  readonly #decoder = new TextDecoder()
  /** What has been announced without being on the screen, oldest first. */
  readonly announcements: TestAnnouncement[] = []
  #running = false
  #demanding: boolean
  /** Whether the program has said that text actions reach it. */
  #actions = false
  #textActions = false
  /** The chunks of a message that hasn't all arrived. */
  #partial = ""
  /** In reading order. */
  #nodes = new Map<number, WireNode>()
  /** The elements that are hidden, or inside one that is. */
  readonly #hidden = new Set<number>()
  #root?: number
  #focus?: number
  #seq = 0
  #region?: Region
  #presentation: Presentation = "replace"

  constructor(options: TestTerminalOptions) {
    this.#options = options
    this.#demanding = options.demand !== false
  }

  /** Takes the program's output, which can be split anywhere. */
  write(output: string | Uint8Array) {
    const text = typeof output === "string" ? output : this.#decoder.decode(output, { stream: true })
    for (const sequence of this.#scanner.scan(text).sequences) this.#receive(sequence)
  }

  #receive(sequence: string) {
    if (sequence === fence) return this.#answer("\x1b[?62;22c")
    if (this.#options.supported === false) return
    if (sequence === query) return this.#answer(`\x1b[?2508;${this.#running ? 1 : 2}$y`)
    const [, modes, letter] = /^\x1b\[\?([\d;]+)([hl])$/.exec(sequence) ?? []
    if (modes) for (const mode of modes.split(";")) this.#setMode(Number(mode), letter === "h")
    const [, params, payload = ""] = /^\x1b\]508;([^;]*);?(.*?)(?:\x07|\x1b\\)$/s.exec(sequence) ?? []
    // A terminal ignores what doesn't have the session's key (§6.2).
    if (this.#running && params?.split(":").includes(`k=${sessionKey.join(".")}`)) this.#message(params, payload)
  }

  #setMode(mode: number, on: boolean) {
    if (mode === 2508) {
      this.#running = on
      this.#actions = false
      this.#textActions = false
      this.#forget()
      if (on) this.#answer(`\x1b[?508;1;1;4;1024;10000;7;${sessionKey.join(";")}y${this.#demanding ? demand : ""}`)
    }
    if (mode === 2509) this.#actions = on && this.#running
    if (mode === 2510) this.#textActions = on && this.#running
  }

  #message(params: string, payload: string) {
    const pairs = new Map(params.split(":").map((pair) => pair.split("=") as [string, string]))
    this.#partial = (pairs.get("n") ?? "0") === "0" ? payload : this.#partial + payload
    if (pairs.get("m") === "1") return
    const json = Buffer.from(this.#partial, "base64").toString()
    this.#partial = ""
    if (pairs.get("t") === "clear") this.#forget()
    if (pairs.get("t") === "announce") this.announcements.push(JSON.parse(json))
    if (pairs.get("t") === "update") this.#update(JSON.parse(json))
  }

  #update(update: Update) {
    if (update.full) this.#forget()
    else if (this.#root === undefined || update.seq !== this.#seq + 1) return this.#answer("\x1b[?508;2;1y")
    this.#seq = update.seq
    this.#root = update.root ?? this.#root
    this.#focus = update.focus ?? this.#focus
    this.#presentation = update.presentation ?? this.#presentation
    if (update.region !== undefined) this.#region = update.region ?? undefined
    for (const node of update.nodes ?? []) this.#nodes.set(node.id, node)
    // Nodes that the root doesn't lead to any more are gone (§8.3).
    const kept = new Map<number, WireNode>()
    this.#hidden.clear()
    const keep = (id: number, hidden: boolean) => {
      const node = this.#nodes.get(id)
      if (!node) return
      kept.set(id, node)
      if (hidden || node.hidden) this.#hidden.add(id)
      for (const child of node.children ?? []) keep(child, this.#hidden.has(id))
    }
    if (this.#root !== undefined) keep(this.#root, false)
    this.#nodes = kept
    if (this.#focus === undefined || !kept.has(this.#focus)) this.#focus = this.#root
  }

  #forget() {
    this.#nodes.clear()
    this.#hidden.clear()
    this.#root = undefined
    this.#focus = undefined
    this.#region = undefined
    this.#presentation = "replace"
    this.#partial = ""
  }

  /** Sends an answer once the program's own code is done, because a program isn't given input while it's writing. */
  #answer(data: string) {
    queueMicrotask(() => this.#options.send(data))
  }

  #node(id: number | undefined): TestNode | undefined {
    const wire = id === undefined ? undefined : this.#nodes.get(id)
    if (!wire) return undefined
    const { children = [], bounds, custom_actions, has_popup, labelled_by, described_by, active_descendant, ...rest } = wire
    const [col, row, cols, rows] = bounds ?? []
    return {
      ...rest,
      ...(bounds && { bounds: { col, row, cols, rows } as Bounds }),
      ...(custom_actions && { customActions: custom_actions }),
      ...(has_popup && { hasPopup: has_popup }),
      ...(labelled_by && { labelledBy: labelled_by }),
      ...(described_by && { describedBy: described_by }),
      ...(active_descendant !== undefined && { activeDescendant: active_descendant }),
      children: children.flatMap((child) => this.#node(child) ?? []),
    }
  }

  /** The tree the program has sent, or undefined if it has sent none, or taken it back. */
  get root(): TestNode | undefined {
    return this.#node(this.#root)
  }

  /** The element the user's attention is on. If that's hidden, it's the nearest one around it that isn't (§11.2). */
  get focused(): TestNode | undefined {
    let id = this.#focus
    while (id !== undefined && this.#hidden.has(id))
      id = [...this.#nodes.values()].find((node) => node.children?.includes(id!))?.id
    return this.#node(id)
  }

  /** The current item of a focused element that keeps the focus itself, such as a field that filters a list. */
  get active(): TestNode | undefined {
    if (this.#focus === undefined || this.#hidden.has(this.#focus)) return undefined
    const id = this.#nodes.get(this.#focus)?.active_descendant
    return id === undefined || this.#hidden.has(id) ? undefined : this.#node(id)
  }

  /** The part of the screen an inline program draws in. */
  get region(): Region | undefined {
    return this.#region
  }

  get presentation(): Presentation {
    return this.#presentation
  }

  /** The elements with a role, and with a label if there is one, in reading order. It leaves out hidden ones. */
  findAll(role: Element["role"], label?: string): TestNode[] {
    const found = [...this.#nodes.values()].filter((node) => node.role === role && !this.#hidden.has(node.id))
    return found.filter((node) => label === undefined || node.label === label).map((node) => this.#node(node.id)!)
  }

  /** The first element with a role, and with a label if there is one. It's an error if there's none. */
  find(role: Element["role"], label?: string): TestNode {
    const [found] = this.findAll(role, label)
    const name = label === undefined ? role : `${role} ${JSON.stringify(label)}`
    if (!found) throw new Error(`There's no ${name} in the tree:\n${this.format() || "(no tree)"}`)
    return found
  }

  /** The tree as text, one element to a line, as the library's `format` writes it. It's empty without a tree. */
  format(): string {
    const lines = (id: number, indent: string): string[] => {
      const node = this.#nodes.get(id)
      if (!node) return []
      const children = (node.children ?? []).flatMap((child) => lines(child, `${indent}  `))
      return [indent + formatNode(node, id === this.#focus), ...children]
    }
    return this.#root === undefined ? "" : lines(this.#root, "").join("\n")
  }

  /** Does something to an element, as a screen reader would. */
  act(node: TestNode, name: Exclude<ActionName, "custom" | "set_value" | "set_selection">) {
    this.#check(node, name)
    this.#send(node, numericActions.indexOf(name) + 1)
  }

  /** Does one of the program's own actions, by its id. */
  actCustom(node: TestNode, id: number) {
    const listed = this.#nodes.get(node.id)?.custom_actions?.some((action) => action.id === id)
    this.#check(node, "custom", listed)
    this.#send(node, numericActions.indexOf("custom") + 1, id)
  }

  /** Sets a text field's value, or a slider's number. */
  setValue(node: TestNode, value: string | number) {
    this.#check(node, "set_value")
    this.#sendText(node, "set_value", typeof value === "number" ? { num: value } : { value })
  }

  /** Moves the caret, or selects text. The offsets are in code points. */
  setSelection(node: TestNode, anchor: number, focus = anchor) {
    this.#check(node, "set_selection")
    this.#sendText(node, "set_selection", { anchor, focus })
  }

  /** A terminal only offers what an element lists, so doing anything else is a mistake in the test or the program. */
  #check(node: TestNode, name: ActionName, listed = this.#nodes.get(node.id)?.actions?.some((a) => a === name)) {
    const what = `${node.role} ${JSON.stringify(node.label ?? "")}`
    if (!this.#nodes.has(node.id)) throw new Error(`The ${what} isn't in the tree any more`)
    if (this.#hidden.has(node.id)) throw new Error(`The ${what} is hidden`)
    if (!listed) throw new Error(`The ${what} doesn't offer the action ${name}`)
    if (!this.#actions) throw new Error("The program hasn't said that it takes actions")
    if ((name === "set_value" || name === "set_selection") && !this.#textActions)
      throw new Error("The program hasn't said that it takes text actions")
  }

  #send({ id }: TestNode, ...numbers: number[]) {
    this.#options.send(`\x1b[?508;${[4, Math.floor(id / 65536), id % 65536, ...numbers].join(";")}y`)
  }

  #sendText({ id }: TestNode, name: string, data: object) {
    const payload = Buffer.from(JSON.stringify(data)).toString("base64")
    this.#options.send(`\x1b]508;t=action:node=${id}:do=${name};${payload}\x1b\\`)
  }

  /** A screen reader starts reading trees. */
  demand() {
    this.#demanding = true
    if (this.#running) this.#options.send(demand)
  }

  /** The last screen reader stops reading trees. */
  idle() {
    this.#demanding = false
    if (this.#running) this.#options.send("\x1b[?508;3y")
  }
}

const demand = "\x1b[?508;2y"
