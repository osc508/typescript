import type { Element, Tree } from "./element.ts"
import { wire } from "./node.ts"

/**
 * Writes a tree out as it would be sent, for a test to compare, one element to a line, without a terminal (§11.5):
 *
 *     group "Files"
 *       option "main.ts" selected 1/2 [click] *
 *
 * The focus is marked with a star. Don't log the result: it has everything that's on screen in it (§12.4).
 */
export function format(tree: Tree): string {
  const lines = (element: Element, indent: string): string[] => {
    const node = wire(element)
    const value = node.secret && element.value !== undefined ? "" : node.value
    return [
      indent + formatNode({ ...node, value }, Boolean(element.key) && element.key === tree.focus),
      ...(element.children ?? []).flatMap((child) => lines(child, `${indent}  `)),
    ]
  }
  return lines(tree.root, "").join("\n")
}

const states = ["busy", "disabled", "required", "invalid", "secret", "multiselectable", "readonly"] as const

/** An element with the names that are sent. */
export type FormattedNode = ReturnType<typeof wire>

/** Writes one element out, without what's inside it. */
export function formatNode(node: Omit<FormattedNode, "bounds">, focused: boolean) {
  const { value } = node
  const actions = [...(node.actions ?? []), ...(node.custom_actions ?? []).map((action) => action.label)]
  const parts = [
    node.role,
    node.label && JSON.stringify(node.label),
    value !== undefined && `value=${JSON.stringify(value)}`,
    node.placeholder && `placeholder=${JSON.stringify(node.placeholder)}`,
    node.description && `(${node.description})`,
    node.selected && "selected",
    node.checked !== undefined && `checked=${node.checked}`,
    node.pressed !== undefined && `pressed=${node.pressed}`,
    node.expanded !== undefined && (node.expanded ? "expanded" : "collapsed"),
    node.has_popup && `has_popup=${node.has_popup}`,
    node.orientation && `orientation=${node.orientation}`,
    ...states.map((state) => node[state] && state),
    node.level && `level=${node.level}`,
    node.num !== undefined && `num=${node.num}`,
    node.pos && `${node.pos}/${node.size ?? "?"}`,
    node.selection && `caret=${node.selection.focus}`,
    actions.length > 0 && `[${actions.join(", ")}]`,
    focused && "*",
  ]
  return parts.filter(Boolean).join(" ")
}
