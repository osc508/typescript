import type { Element, Tree } from "./element.ts"

/**
 * Writes a tree out for a test to compare, one element to a line, without a terminal (§12.5):
 *
 *     group "Files"
 *       option "main.go" selected 1/2 [click] *
 *
 * The focus is marked with a star. Don't log the result: it has everything that's on screen in it (§13.4).
 */
export function format(tree: Tree): string {
  const states = ["busy", "disabled", "required", "invalid", "protected", "multiselectable", "readonly"] as const
  const lines = (element: Element, indent: string): string[] => {
    const actions = [...(element.actions ?? []), ...(element.customActions ?? []).map((action) => action.label)]
    const parts = [
      element.role,
      element.label && JSON.stringify(element.label),
      element.value !== undefined && `value=${JSON.stringify(element.protected ? "" : element.value)}`,
      element.placeholder && `placeholder=${JSON.stringify(element.placeholder)}`,
      element.description && `(${element.description})`,
      element.selected && "selected",
      element.checked !== undefined && `checked=${element.checked}`,
      element.pressed !== undefined && `pressed=${element.pressed}`,
      element.expanded !== undefined && (element.expanded ? "expanded" : "collapsed"),
      ...states.map((state) => element[state] && state),
      element.level && `level=${element.level}`,
      element.pos && `${element.pos}/${element.size ?? "?"}`,
      element.selection && `caret=${element.selection.focus}`,
      actions.length > 0 && `[${actions.join(", ")}]`,
      element.key !== undefined && element.key === tree.focus && "*",
    ]
    return [
      indent + parts.filter(Boolean).join(" "),
      ...(element.children ?? []).flatMap((child) => lines(child, `${indent}  `)),
    ]
  }
  return lines(tree.root, "").join("\n")
}
