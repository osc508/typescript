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
  const states = ["busy", "disabled", "required", "invalid", "secret", "multiselectable", "readonly"] as const
  const lines = (element: Element, indent: string): string[] => {
    const node = wire(element)
    const value = node.secret && element.value !== undefined ? "" : node.value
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
      ...states.map((state) => node[state] && state),
      node.level && `level=${node.level}`,
      node.num !== undefined && `num=${node.num}`,
      node.pos && `${node.pos}/${node.size ?? "?"}`,
      node.selection && `caret=${node.selection.focus}`,
      actions.length > 0 && `[${actions.join(", ")}]`,
      element.key && element.key === tree.focus && "*",
    ]
    return [
      indent + parts.filter(Boolean).join(" "),
      ...(element.children ?? []).flatMap((child) => lines(child, `${indent}  `)),
    ]
  }
  return lines(tree.root, "").join("\n")
}
