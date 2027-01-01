/** What an element is. Roles are ARIA's (§7.6). */
export type Role =
  | "generic"
  | "group"
  | "region"
  | "heading"
  | "paragraph"
  | "text"
  | "separator"
  | "toolbar"
  | "document"
  | "log"
  | "status"
  | "alert"
  | "timer"
  | "figure"
  | "image"
  | "note"
  | "code"
  | "terminal"
  | "button"
  | "link"
  | "checkbox"
  | "radio"
  | "radiogroup"
  | "switch"
  | "textbox"
  | "searchbox"
  | "combobox"
  | "slider"
  | "spinbutton"
  | "progressbar"
  | "meter"
  | "scrollbar"
  | "list"
  | "listitem"
  | "listbox"
  | "option"
  | "menu"
  | "menubar"
  | "menuitem"
  | "menuitemcheckbox"
  | "menuitemradio"
  | "tablist"
  | "tab"
  | "tabpanel"
  | "tree"
  | "treeitem"
  | "table"
  | "grid"
  | "row"
  | "rowgroup"
  | "cell"
  | "gridcell"
  | "columnheader"
  | "rowheader"
  | "dialog"
  | "alertdialog"
  | "tooltip"

/** The actions terminals send as numbers, from 1 (§9.1). */
export const numericActions = [
  "click",
  "focus",
  "expand",
  "collapse",
  "increment",
  "decrement",
  "scroll_into_view",
  "scroll_up",
  "scroll_down",
  "show_context_menu",
  "dismiss",
  "custom",
] as const satisfies readonly ActionName[]

/** Something that can be done to an element (§9.1). */
export type ActionName =
  | "click"
  | "focus"
  | "expand"
  | "collapse"
  | "increment"
  | "decrement"
  | "scroll_into_view"
  | "scroll_up"
  | "scroll_down"
  | "show_context_menu"
  | "dismiss"
  | "custom"
  | "set_value"
  | "set_selection"

/** What an element opens (§7.3). */
export type Popup = "menu" | "listbox" | "tree" | "grid" | "dialog"

/** Which way an element runs (§7.3). */
export type Orientation = "horizontal" | "vertical"

/** How changes to an element are announced (§7.4). */
export type Live = "off" | "polite" | "assertive"

/** How soon an announcement is spoken: once the screen reader has finished speaking, or right away. */
export type Priority = "polite" | "assertive"

/** An action of the program's own (§9.2). `id` is 1 to 65535. */
export interface CustomAction {
  id: number
  label: string
}

/** A caret, when both ends are equal, or a selection, in code points into `value`. See {@link codePointOffset}. */
export interface Selection {
  anchor: number
  focus: number
}

/**
 * A rectangle of cells, relative to the program's region: the whole screen for a fullscreen program. Terminals use it to
 * show what a screen reader is reading, so give it to the focused element and to those that take actions.
 */
export interface Bounds {
  readonly col: number
  readonly row: number
  readonly cols: number
  readonly rows: number
}

/** One control and what's inside it (§7.3). Fields left out aren't sent. */
export interface Element {
  /**
   * Names the element, and has to be the same from one tree to the next for the terminal to see it as the same
   * element. Use something that belongs to the thing shown, such as a file's path, rather than its row. Keys are
   * unique in the whole tree. An element with no key is named after its parent and its place in it, and so is one whose
   * key is already taken.
   *
   * Items in a list need a key. Without one, an item that scrolls into another's place looks like the same item with a
   * new label (§7.2).
   */
  key?: string
  role: Role
  label?: string
  value?: string
  description?: string
  placeholder?: string
  lang?: string

  /** Actions the element accepts. The terminal offers no others. */
  actions?: readonly Exclude<ActionName, "custom">[]
  customActions?: readonly CustomAction[]
  /** Does what an action asks for. It's never sent, and {@link Client.handle} runs it. */
  onAction?: (action: Action) => void

  /** `false` says the element can be selected but isn't, which is different from leaving it out. */
  selected?: boolean
  /**
   * `"mixed"` is only for a `checkbox` or `menuitemcheckbox` that stands for several others, when only some of them are
   * checked (§7.3). Terminals take it for false on a `radio`, `menuitemradio` or `switch`.
   */
  checked?: boolean | "mixed"
  expanded?: boolean
  pressed?: boolean
  /** What it opens, such as a menu for a button that opens one. `expanded` says whether that's open now. */
  hasPopup?: Popup
  /**
   * Which way it runs, if that isn't the usual way for its role. It tells people which arrow keys to press. A `slider`,
   * `tablist`, `toolbar`, `menubar` and `separator` are usually horizontal. A `scrollbar`, `listbox`, `menu` and `tree`
   * are usually vertical, and a `radiogroup` has no usual way. Other roles can't have it (§7.3).
   */
  orientation?: Orientation

  busy?: boolean
  /**
   * Only for a `button`, `link`, `checkbox`, `switch`, `radio`, `radiogroup`, `textbox`, `searchbox`, `combobox`,
   * `listbox`, `option`, `slider`, `spinbutton`, `scrollbar`, `menu`, `menubar`, `menuitem`, `menuitemcheckbox`,
   * `menuitemradio`, `tablist`, `tab`, `tree`, `treeitem`, `grid`, `row`, `gridcell`, `columnheader`, `rowheader`,
   * `group`, `toolbar`, or a `separator` that can have the focus (§7.3).
   */
  disabled?: boolean
  /**
   * Only for a `checkbox`, `switch`, `radiogroup`, `textbox`, `searchbox`, `combobox`, `listbox`, `tree`, `spinbutton`,
   * `gridcell`, `columnheader` or `rowheader` (§7.3). A choice between radio buttons is required as a whole, so set it
   * on the `radiogroup` and not on each `radio`.
   */
  required?: boolean
  invalid?: boolean
  /** A secret. Its value is never sent (§12.3). */
  secret?: boolean
  /** The old name of `secret`. It's an error, so that a password marked with it isn't sent as ordinary text. */
  protected?: never
  multiline?: boolean
  multiselectable?: boolean
  readonly?: boolean

  num?: number
  min?: number
  max?: number
  step?: number

  /** 1-based. `size` may be more than the elements present, for long lists that only include what's on screen. */
  pos?: number
  size?: number
  level?: number
  rows?: number
  cols?: number
  /** 0-based, like `col`. */
  row?: number
  col?: number

  live?: Live
  selection?: Selection
  bounds?: Bounds

  /** Keys of other elements in the tree. */
  labelledBy?: readonly string[]
  describedBy?: readonly string[]
  controls?: readonly string[]
  activeDescendant?: string

  children?: readonly Element[]
}

/** The part of the screen an inline program draws in (§7.5). */
export interface Region {
  rows: number
  /** The region's row the cursor is on after a frame, from 0. The last one if it's left out. */
  cursor?: number
}

/** Whether a tree stands in for the terminal's text or adds to it (§11.3). */
export type Presentation = "replace" | "supplement"

/** A program's whole interface, as it is on screen now. */
export interface Tree {
  root: Element
  /** The key of the element the user's attention is on. Left out, or missing from the tree, means the root. */
  focus?: string
  /** `replace` if left out. */
  presentation?: Presentation
  /** Left out for fullscreen programs. */
  region?: Region
}

/** Something a consumer asked the program to do. */
export type Action = {
  /** The key of the element to act on. */
  key: string
} & ActionDetail

export type ActionDetail =
  | { name: Exclude<ActionName, "custom" | "set_value" | "set_selection"> }
  /** `customId` is the id of one of the element's `customActions`. */
  | { name: "custom"; customId: number }
  /**
   * `value` or `num` is there, depending on the element. `value` has no control characters, except for line breaks and
   * tabs if the element is multiline.
   */
  | { name: "set_value"; value?: string; num?: number }
  | { name: "set_selection"; selection: Selection }
