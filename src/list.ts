import type { Element } from "./element.ts"

export interface ListState {
  /** The key of the item that Enter would choose. */
  current?: string
  /**
   * Whether the user went to that item, such as with the arrow keys. It has to be false again as soon as a key edits the
   * text or moves the caret, because screen readers only echo typing while the field has the focus.
   */
  atItem: boolean
}

/**
 * Connects a text field to the list that it filters (§7.10), and gives the key to use as the tree's `focus`. The list is
 * undefined while it isn't showing.
 *
 * This sets the field's `controls` and `activeDescendant`, and `expanded` if it's a combobox. An item that isn't in the
 * list doesn't count. The field and the list need keys.
 */
export function connectList(field: Element, list: Element | undefined, state: ListState): string | undefined {
  if (field.role === "combobox") field.expanded = list !== undefined
  field.controls = list?.key === undefined ? undefined : [list.key]
  const current = list && state.current !== undefined && shows(list, state.current) ? state.current : undefined
  field.activeDescendant = state.atItem ? undefined : current
  return state.atItem && current !== undefined ? current : field.key
}

/** Whether something inside has the key, and isn't hidden. */
const shows = (element: Element, key: string): boolean =>
  !element.hidden && !!element.children?.some((child) => !child.hidden && (child.key === key || shows(child, key)))
