import { expect, test } from "bun:test"
import { Client, format, type Action, type Options, type Tree } from "../src/index.ts"
import { TestTerminal, type TestTerminalOptions } from "../src/testing.ts"

const files = (current: string, ...names: string[]): Tree => ({
  root: {
    key: "root",
    role: "group",
    label: "Finder",
    children: [
      {
        key: "filter",
        role: "combobox",
        label: "File",
        value: "né",
        selection: { anchor: 2, focus: 2 },
        actions: ["set_value", "set_selection"],
        controls: ["files"],
        activeDescendant: current,
        bounds: { col: 6, row: 0, cols: 20, rows: 1 },
      },
      {
        key: "files",
        role: "listbox",
        label: "Files",
        children: names.map((name, i) => ({
          key: name,
          role: "option",
          label: name,
          selected: name === current,
          pos: i + 1,
          size: names.length,
          actions: ["click"],
          customActions: [{ id: 7, label: "Rename" }],
        })),
      },
    ],
  },
  focus: "filter",
})

/** A program that publishes `tree` whenever it's wanted, on a pretend terminal. */
async function started(tree: Tree, options: Partial<TestTerminalOptions> = {}, client: Partial<Options> = {}) {
  const actions: Action[] = []
  const app = {
    actions,
    written: "",
    terminal: new TestTerminal({ send: (data) => app.client.feed(data), ...options }),
    client: new Client({
      name: "test",
      write: (data) => {
        app.written += data
        app.terminal.write(data)
      },
      onDemand: () => app.client.publish(tree),
      onAction: (action) => actions.push(action),
      textActions: true,
      ...client,
    }),
  }
  app.client.start()
  await Bun.sleep(1)
  return app
}

test("keeps the tree that a program sends, as it changes", async () => {
  const before = files("a", "a", "b")
  const { client, terminal } = await started(before)
  expect(terminal.format()).toBe(format(before))
  expect(terminal.focused).toMatchObject({
    role: "combobox",
    value: "né",
    selection: { anchor: 2, focus: 2 },
    bounds: { col: 6, row: 0, cols: 20, rows: 1 },
  })
  expect(terminal.active?.label).toBe("a")
  expect(terminal.focused?.controls).toEqual([terminal.find("listbox").id])

  const after = { ...files("c", "b", "c"), focus: "c", region: { rows: 5 }, presentation: "supplement" as const }
  client.publish(after)
  expect(terminal.format()).toBe(format(after))
  expect(terminal.findAll("option").map(({ label, pos }) => [label, pos])).toEqual([["b", 1], ["c", 2]])
  expect(terminal.focused?.label).toBe("c")
  expect(terminal.active).toBeUndefined()
  expect(terminal.region).toEqual({ rows: 5 })
  expect(terminal.presentation).toBe("supplement")
  expect(terminal.root?.children.map(({ role }) => role)).toEqual(["combobox", "listbox"])
})

test("finds elements in reading order, however they were sent", async () => {
  const { client, terminal } = await started(files("a", "a", "b", "c"))
  client.publish(files("a", "new", "c", "a"))
  expect(terminal.findAll("option").map(({ label }) => label)).toEqual(["new", "c", "a"])
})

test("puts long messages together, and takes output that's split anywhere", async () => {
  const names = Array.from({ length: 200 }, (_, i) => `ß${i}`)
  const { written } = await started(files("ß0", ...names))
  expect(written).toContain(":m=1;")
  const sent: string[] = []
  const terminal = new TestTerminal({ send: (data) => sent.push(data) })
  // The bytes of a character can come apart too.
  for (const byte of Buffer.from("ß" + written)) terminal.write(Uint8Array.of(byte))
  expect(terminal.findAll("option").map(({ label }) => label)).toEqual(names)
  await Bun.sleep(1)
  expect(sent.slice(0, 2)).toEqual(["\x1b[?2508;2$y", "\x1b[?62;22c"])
})

test("acts on elements", async () => {
  const { terminal, actions } = await started(files("a", "a", "b"))
  terminal.act(terminal.find("option", "b"), "click")
  terminal.actCustom(terminal.find("option", "a"), 7)
  terminal.setValue(terminal.focused!, "ñ")
  terminal.setSelection(terminal.focused!, 1)
  terminal.setSelection(terminal.focused!, 0, 2)
  expect(actions).toEqual([
    { key: "b", name: "click" },
    { key: "a", name: "custom", customId: 7 },
    { key: "filter", name: "set_value", value: "ñ" },
    { key: "filter", name: "set_selection", selection: { anchor: 1, focus: 1 } },
    { key: "filter", name: "set_selection", selection: { anchor: 0, focus: 2 } },
  ])
})

test("says what an element opens", async () => {
  const { terminal } = await started({ root: { role: "button", label: "Sort", expanded: false, hasPopup: "menu" } })
  expect(terminal.find("button", "Sort")).toMatchObject({ expanded: false, hasPopup: "menu" })
  expect(terminal.format()).toBe('button "Sort" collapsed has_popup=menu *')
})

test("sets numbers", async () => {
  const { terminal, actions } = await started({ root: { key: "volume", role: "slider", num: 1, actions: ["set_value"] } })
  terminal.setValue(terminal.find("slider"), 5)
  expect(actions).toEqual([{ key: "volume", name: "set_value", num: 5 }])
})

test("says what's wrong with a test, or with the program", async () => {
  const { client, terminal } = await started(files("a", "a", "b"))
  const gone = terminal.find("option", "b")
  client.publish(files("a", "a"))
  expect(() => terminal.act(gone, "click")).toThrow("isn't in the tree any more")
  expect(() => terminal.act(terminal.find("option"), "focus")).toThrow("doesn't offer the action focus")
  expect(() => terminal.actCustom(terminal.find("option"), 8)).toThrow("doesn't offer the action custom")
  expect(() => terminal.find("button", "OK")).toThrow('There\'s no button "OK" in the tree:\ngroup "Finder"')

  const deaf = await started(files("a", "a"), {}, { onAction: undefined })
  expect(() => deaf.terminal.act(deaf.terminal.find("option"), "click")).toThrow("takes actions")
  const textless = await started(files("a", "a"), {}, { textActions: false })
  expect(() => textless.terminal.setValue(textless.terminal.focused!, "x")).toThrow("takes text actions")
})

test("doesn't expose what's hidden", async () => {
  const tree = files("a", "a", "b")
  const [filter, list] = tree.root.children!
  const { client, terminal } = await started(tree)
  const option = terminal.find("option", "a")
  client.publish({ ...tree, root: { ...tree.root, children: [filter!, { ...list!, hidden: true }] } })
  expect(terminal.findAll("listbox")).toEqual([])
  expect(terminal.findAll("option")).toEqual([])
  expect(terminal.focused?.label).toBe("File")
  expect(terminal.active).toBeUndefined()
  expect(terminal.format()).toContain('listbox "Files" hidden\n')
  expect(() => terminal.act(option, "click")).toThrow("is hidden")
  // The nearest element around a hidden focus that isn't hidden has the focus instead.
  client.publish({ ...tree, focus: "a", root: { ...tree.root, children: [filter!, { ...list!, hidden: true }] } })
  expect(terminal.focused?.label).toBe("Finder")
  client.publish(tree)
  expect(terminal.active?.label).toBe("a")
})

test("a terminal without support has no tree", async () => {
  const { client, terminal, written } = await started(files("a", "a"), { supported: false })
  expect(client.supported).toBe(false)
  expect(terminal.root).toBeUndefined()
  expect(terminal.format()).toBe("")
  expect(written).toBe("\x1b[?2508$p\x1b[c")
})

test("only gets trees while a screen reader reads them", async () => {
  const { client, terminal } = await started(files("a", "a"), { demand: false })
  expect(client.supported).toBe(true)
  expect(client.wanted).toBe(false)
  expect(terminal.root).toBeUndefined()
  terminal.demand()
  expect(terminal.focused?.label).toBe("File")
  terminal.idle()
  expect(client.wanted).toBe(false)
})

test("hears announcements, and forgets the tree when it's cleared or the session ends", async () => {
  const tree = files("a", "a")
  const { client, terminal } = await started(tree)
  client.announce("Copied", "assertive")
  expect(terminal.announcements).toEqual([{ text: "Copied", priority: "assertive" }])
  client.clear()
  expect(terminal.root).toBeUndefined()
  client.publish(tree)
  expect(terminal.root).toBeDefined()
  await client.suspend()
  expect(terminal.root).toBeUndefined()
  client.resume()
  await Bun.sleep(1)
  expect(terminal.root).toBeDefined()
  await client.close()
  expect(terminal.root).toBeUndefined()
})

test("ignores messages without the session key, and asks for a whole tree after a gap", async () => {
  const app = await started(files("a", "a"))
  app.terminal.write("\x1b]508;t=clear\x1b\\")
  expect(app.terminal.root).toBeDefined()
  const skipped = Buffer.from(JSON.stringify({ seq: 9, focus: 1 })).toString("base64")
  app.terminal.write(`\x1b]508;t=update:k=1.2.3;${skipped}\x1b\\`)
  expect(app.terminal.focused?.role).toBe("combobox")
  await Bun.sleep(1)
  expect(app.written.match(/t=update:f=1/g)).toHaveLength(2)
})
