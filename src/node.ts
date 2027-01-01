import type { Action, ActionDetail, Bounds, Element, Priority, Region, Tree } from "./element.ts"

// Limits that hold whatever the terminal advertises (§13).
const maxDepth = 64
const maxChildren = 2000
export const maxText = 1024
const maxValue = 16 * 1024
const maxCustomActions = 16
/** The most columns or rows a terminal can have. */
const maxCells = 65535

const reasons = {
  "too-deep": "the tree is more than 64 levels deep",
  "too-many-children": "an element has more than 2000 children",
  "too-many-nodes": "the tree has more nodes than the terminal takes",
  "too-large": "the update is larger than the terminal takes",
}

/**
 * Why a tree can't be sent. These are bugs in the program: the terminal would turn the tree down too, and it still has
 * the last one that could be sent.
 */
export class TreeError extends Error {
  override readonly name = "TreeError"
  readonly code: keyof typeof reasons

  constructor(code: keyof typeof reasons) {
    super(`osc508: ${reasons[code]}`)
    this.code = code
  }
}

interface Update {
  seq: number
  full?: true
  root?: number
  focus?: number
  name?: string
  presentation?: string
  region?: string
  nodes: string[]
}

/** A tree with ids. Nodes are kept as their JSON, so a later change to the program's elements can't reach them. */
export interface Compiled {
  root: number
  focus: number
  presentation: string
  region: string
  nodes: Map<number, string>
  placed: Map<number, Placed>
  /** Every element's id, by its key. */
  ids: ReadonlyMap<string, number>
}

/** What a client has to remember about an element that it sent. */
export interface Placed {
  key: string
  actions: ReadonlySet<string>
  custom: ReadonlySet<number>
  lines: boolean
  onAction?: (action: Action) => void
}

/** Whether an element lists an action. */
export const offers = (placed: Placed, action: ActionDetail) =>
  action.name === "custom" ? placed.custom.has(action.customId) : placed.actions.has(action.name)

/** Gives elements ids that stay the same for as long as their keys do. */
export class Compiler {
  #ids = new Map<string, number>()
  #next = 0

  #id(key: string) {
    const known = this.#ids.get(key)
    if (known !== undefined) return known
    this.#next += 1
    this.#ids.set(key, this.#next)
    return this.#next
  }

  compile(tree: Tree, maxNodes: number): Compiled {
    // Ids first, because relationships can point forwards.
    const all: { element: Element; id: number; key: string; children: number[] }[] = []
    const used = new Map<string, number>()
    const place = (element: Element, fallback: string, depth: number): number => {
      if (depth > maxDepth) throw new TreeError("too-deep")
      if ((element.children?.length ?? 0) > maxChildren) throw new TreeError("too-many-children")
      if (used.size >= maxNodes) throw new TreeError("too-many-nodes")
      let key = element.key || fallback
      // A second element with a key is named after its place, so that the rest of the tree still gets through.
      if (used.has(key)) key = fallback
      while (used.has(key)) key += "\0"
      const id = this.#id(key)
      used.set(key, id)
      const children: number[] = []
      all.push({ element, id, key, children })
      for (const [index, child] of (element.children ?? []).entries())
        children.push(place(child, `${key}\0/${index}`, depth + 1))
      return id
    }
    const root = place(tree.root, "\0root", 1)

    const related = (keys?: readonly string[]) => {
      const ids = (keys ?? []).flatMap((key) => used.get(key) ?? [])
      return ids.length > 0 ? ids : undefined
    }
    const out: Compiled = {
      root,
      focus: (tree.focus && used.get(tree.focus)) || root,
      presentation: tree.presentation ?? "replace",
      region: JSON.stringify(region(tree.region)),
      nodes: new Map(),
      placed: new Map(),
      ids: used,
    }
    for (const { element, id, key, children } of all) {
      const wired = wire(element)
      const node = {
        id,
        ...wired,
        children: children.length > 0 ? children : undefined,
        labelled_by: related(element.labelledBy),
        described_by: related(element.describedBy),
        controls: related(element.controls),
        active_descendant: element.activeDescendant ? used.get(element.activeDescendant) : undefined,
      }
      out.nodes.set(id, JSON.stringify(node))
      out.placed.set(id, {
        key,
        actions: new Set(wired.actions),
        custom: new Set(wired.custom_actions?.map((action) => action.id)),
        lines: hasLines(element),
        onAction: element.onAction,
      })
    }
    this.#forget(used)
    return out
  }

  /** Drops ids that have been gone a while, so scrolling through a long history doesn't keep every row of it. */
  #forget(used: Map<string, number>) {
    if (this.#ids.size < 4096 + 4 * used.size) return
    this.#ids = new Map(used)
  }
}

/** Whether an element's value can have more than one line. */
const hasLines = (element: Element) =>
  element.multiline === true || element.role === "document" || element.role === "code" || element.role === "log"

/** Copies an element, making it fit the limits (§13) and the rules on text (§12.1). Text that's too long is cut. */
export function wire(element: Element) {
  const text = (value?: string) => (value ? clean(value, maxText) : undefined)
  const flag = (value?: boolean) => value || undefined
  const finite = (value?: number) => (Number.isFinite(value) ? value : undefined)
  const count = (value?: number) => index(value) || undefined
  // The types rule the old name out, but not every program is type checked, and this one hides a password.
  const secret = flag(element.secret || Boolean(element.protected))
  // A secret's value stays here, and so does how long it is (§12.3).
  const value =
    element.value !== undefined && !secret ? clean(element.value, maxValue, hasLines(element)) : undefined
  const some = <T>(items: T[]) => (items.length > 0 ? items : undefined)
  const custom = (element.customActions ?? [])
    .filter((action) => Number.isInteger(action.id) && action.id >= 1 && action.id <= 65535)
    .slice(0, maxCustomActions)
    .map((action) => ({ id: action.id, label: clean(action.label, maxText) }))
  return {
    role: element.role,
    label: text(element.label),
    value,
    description: text(element.description),
    placeholder: text(element.placeholder),
    lang: text(element.lang),
    // The types rule "custom" out, but not every program is type checked. Its own list says that instead (§9.1).
    actions: some((element.actions ?? []).filter((action: string) => action !== "custom")),
    custom_actions: some(custom),
    selected: element.selected,
    checked: element.checked,
    expanded: element.expanded,
    pressed: element.pressed,
    has_popup: element.hasPopup,
    orientation: element.orientation,
    busy: flag(element.busy),
    disabled: flag(element.disabled),
    required: flag(element.required),
    invalid: flag(element.invalid),
    secret,
    multiline: flag(element.multiline),
    multiselectable: flag(element.multiselectable),
    readonly: flag(element.readonly),
    num: finite(element.num),
    min: finite(element.min),
    max: finite(element.max),
    step: finite(element.step),
    pos: count(element.pos),
    size: count(element.size),
    level: count(element.level),
    rows: count(element.rows),
    cols: count(element.cols),
    row: index(element.row),
    col: index(element.col),
    live: element.live,
    selection: secret ? undefined : selection(element, value ?? ""),
    bounds: element.bounds && cells(element.bounds),
  }
}

/** A whole number from 0, or undefined if it can't be one. */
const index = (value?: number) =>
  value !== undefined && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : undefined

/** The whole cells that bounds cover, without what's above or to the left of the screen (§7.5). */
function cells({ col, row, cols, rows }: Bounds) {
  if (![col, row, cols, rows].every(Number.isFinite)) return undefined
  const span = (start: number, length: number) => {
    const from = Math.min(Math.max(Math.floor(start), 0), maxCells)
    return [from, Math.min(Math.max(Math.ceil(start + length) - from, 0), maxCells)] as const
  }
  const [left, width] = span(col, cols)
  const [top, height] = span(row, rows)
  return [left, top, width, height]
}

/**
 * A region that terminals take (§8.6). One without rows, or with more than a terminal can have, is no region, and a
 * cursor outside it is on the last row.
 */
function region(region?: Region) {
  const rows = index(region?.rows)
  if (!rows || rows > maxCells) return null
  const cursor = index(region?.cursor)
  return { rows, cursor: cursor !== undefined && cursor < rows ? cursor : undefined }
}

function selection(element: Element, value: string) {
  if (!element.selection || !Number.isFinite(element.selection.anchor + element.selection.focus)) return undefined
  const length = codePointOffset(value, value.length)
  const clamp = (offset: number) => Math.min(Math.max(Math.trunc(offset), 0), length)
  return { anchor: clamp(element.selection.anchor), focus: clamp(element.selection.focus) }
}

/** Converts an index into a JavaScript string to the code points that selections are counted in (§7.8). */
export function codePointOffset(text: string, index: number) {
  let count = 0
  for (let at = 0; at < Math.min(index, text.length); count++) at += text.codePointAt(at)! > 0xffff ? 2 : 1
  return count
}

/** Converts an offset in code points to an index into a JavaScript string. */
export function stringIndex(text: string, offset: number) {
  let at = 0
  for (let count = 0; count < offset && at < text.length; count++) at += text.codePointAt(at)! > 0xffff ? 2 : 1
  return at
}

/**
 * Replaces each control character with a space, so offsets into the text still hold, and cuts the text to a number of
 * bytes without splitting a character.
 */
export function clean(text: string, limit: number, lines = false) {
  const safe = text.toWellFormed().replace(lines ? /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g : /[\x00-\x1f\x7f-\x9f]/g, " ")
  if (safe.length * 3 <= limit || Buffer.byteLength(safe) <= limit) return safe
  const ellipsis = "…"
  const bytes = Buffer.from(safe)
  let cut = limit - Buffer.byteLength(ellipsis)
  while (cut > 0 && (bytes[cut]! & 0xc0) === 0x80) cut--
  return bytes.toString("utf8", 0, cut) + ellipsis
}

/** Text for the program to put in an element, without control characters that nobody could have typed into it. */
export const typed = (text: string, lines: boolean) =>
  text.replace(lines ? /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g : /[\x00-\x1f\x7f-\x9f]/g, "")

/** The whole tree, as an update that stands on its own. */
export function fullUpdate(tree: Compiled, name: string, seq: number): Update {
  return {
    seq,
    full: true,
    root: tree.root,
    focus: tree.focus,
    name: clean(name, maxText),
    presentation: tree.presentation,
    region: tree.region,
    nodes: [...tree.nodes.values()],
  }
}

/**
 * What changed between two trees, or undefined if nothing did. Nodes that have gone are left for the terminal to
 * notice (§8.3).
 */
export function changes(from: Compiled, to: Compiled, seq: number): Update | undefined {
  const update: Update = {
    seq,
    ...(to.root !== from.root && { root: to.root }),
    ...(to.focus !== from.focus && { focus: to.focus }),
    ...(to.presentation !== from.presentation && { presentation: to.presentation }),
    ...(to.region !== from.region && { region: to.region }),
    nodes: [...to.nodes].filter(([id, json]) => from.nodes.get(id) !== json).map(([, json]) => json),
  }
  return update.nodes.length > 0 || Object.keys(update).length > 2 ? update : undefined
}

export function encode(update: Update) {
  const { region, nodes, ...head } = update
  const fields = JSON.stringify(head).slice(0, -1)
  return `${fields}${region === undefined ? "" : `,"region":${region}`}${nodes.length > 0 ? `,"nodes":[${nodes.join(",")}]` : ""}}`
}

export function encodeAnnouncement(text: string, priority: Priority) {
  return JSON.stringify({ text: clean(text, maxText), priority })
}
