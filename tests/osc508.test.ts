import { afterEach, expect, test } from "bun:test"
import { Client, codePointOffset, format, stringIndex, TreeError } from "../src/index.ts"
import type { Action, Element, Options, Tree } from "../src/index.ts"
import { Compiler } from "../src/node.ts"

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const list = (...labels: string[]): Tree => ({
  root: {
    key: "list",
    role: "listbox",
    label: "Files",
    children: labels.map((label) => ({ key: label, role: "option", label, actions: ["click"] })),
  },
  focus: labels[0],
})

const demand = "\x1b[?508;2y"

/** A client, and a terminal at the other end of its escape sequences. */
async function started({ supported = true, ...options }: Partial<Options> & { supported?: boolean } = {}) {
  const written: string[] = []
  const actions: Action[] = []
  const client: Client = new Client({
    name: "test",
    write: (data) => {
      written.push(data)
      if (data.includes("\x1b[?2508$p") && supported) reply("\x1b[?2508;2$y")
      if (data.includes("\x1b[c")) reply("\x1b[?62;22c")
    },
    onAction: (action) => actions.push(action),
    ...options,
  })
  const reply = (data: string) => queueMicrotask(() => client.feed(data))
  const updates = () => {
    const chunks = written.flatMap((data) => [...data.matchAll(/\x1b\]508;t=update([^;]*);([^\x1b]*)\x1b\\/g)])
    const messages: string[] = []
    let partial = ""
    for (const [, params, payload] of chunks) {
      partial += payload
      if (params!.includes(":m=1")) continue
      messages.push(Buffer.from(partial, "base64").toString())
      partial = ""
    }
    return messages.map((json) => JSON.parse(json))
  }
  client.start()
  await Bun.sleep(1)
  cleanups.push(() => client.close())
  return { client, actions, written, updates }
}

test("sends nothing but the query to a terminal that doesn't know the protocol", async () => {
  const { client, written } = await started({ supported: false })
  client.feed(demand)
  client.publish(list("a"))
  expect(written).toEqual(["\x1b[?2508$p\x1b[c"])
  expect(client.wanted).toBe(false)
})

test("repeats the session key", async () => {
  const { client, written } = await started()
  written.length = 0
  client.feed("\x1b[?508;1;1;4;1024;10000;7;12345;54321;33333y" + demand)
  client.publish(list("a", "b"))
  client.publish({ ...list("a", "b"), focus: "b" })
  client.announce("hi")
  client.clear()
  // The terminal starts a session over if the mode is set again.
  client.feed("\x1b[?508;1;1;4;1024;10000;7;1;2;3y" + demand)
  client.publish(list(...Array.from({ length: 9 }, (_, n) => n + "x".repeat(900))))
  const all = written.join("")
  for (const start of [
    "t=update:f=1:k=12345.54321.33333;",
    "t=update:k=12345.54321.33333;",
    "t=announce:k=12345.54321.33333;",
    "t=clear:k=12345.54321.33333\x1b\\",
    "t=update:f=1:k=1.2.3:i=",
  ])
    expect(all).toContain(start)
  expect(written.every((sequence) => sequence.includes(":k=") && sequence.length <= 4096)).toBe(true)
  // The next session has its own.
  await client.suspend()
  client.resume()
  client.feed(demand)
  client.publish(list("a"))
  expect(written.at(-1)).toContain("t=update:f=1;")
})

test("sends a full tree on demand, then only what changed", async () => {
  const { client, written, updates } = await started({ textActions: true })
  expect(written[1]).toBe("\x1b[?2508h\x1b[?2509h\x1b[?2510h")
  client.publish(list("a", "b"))
  expect(updates()).toEqual([])

  client.feed("\x1b[?508;1;1;4;1024;10000;7y\x1b[?508;2y")
  client.publish(list("a", "b"))
  client.publish(list("a", "b"))
  client.publish({ ...list("a", "b"), focus: "b" })
  client.publish(list("a", "b", "c"))
  const [full, focus, added, ...rest] = updates()
  expect(full).toEqual({
    seq: 1,
    full: true,
    root: 1,
    focus: 2,
    name: "test",
    presentation: "replace",
    region: null,
    nodes: [
      { id: 1, role: "listbox", label: "Files", children: [2, 3] },
      { id: 2, role: "option", label: "a", actions: ["click"] },
      { id: 3, role: "option", label: "b", actions: ["click"] },
    ],
  })
  expect(focus).toEqual({ seq: 2, focus: 3 })
  expect(added.nodes.map((node: { id: number }) => node.id)).toEqual([1, 4])
  expect(added.focus).toBe(2)
  expect(rest).toEqual([])
})

test("answers each demand with a full tree, and stops sending changes if the terminal keeps asking", async () => {
  const { client, updates } = await started()
  const many = (label: string) => list("a", "b", "c", "d", label)
  for (let round = 0; round < 5; round++) {
    client.feed(round === 0 ? demand : "\x1b[?508;2;1y")
    client.publish(many(`x${round}`))
    client.publish(many(`y${round}`))
  }
  expect(updates().map((update) => Boolean(update.full))).toEqual([
    true,
    false,
    true,
    false,
    true,
    false,
    true,
    true,
    true,
    true,
  ])
  client.feed("\x1b[?508;3y")
  expect(client.wanted).toBe(false)
})

test("doesn't count consumers attaching against incremental updates", async () => {
  const { client, updates } = await started()
  const many = (label: string) => list("a", "b", "c", "d", label)
  for (let round = 0; round < 5; round++) {
    client.feed(demand)
    client.publish(many(`x${round}`))
    client.publish(many(`y${round}`))
  }
  expect(updates().map((update) => Boolean(update.full))).toEqual(Array.from({ length: 10 }, (_, i) => i % 2 === 0))
})

test("numbers the chunks of a long message, and keeps each within the limit", async () => {
  const { client, written, updates } = await started()
  client.feed(demand)
  client.publish(list(...Array.from({ length: 300 }, (_, index) => `file number ${index}`)))
  const chunks = written.filter((data) => data.includes("t=update"))
  expect(chunks.length).toBeGreaterThan(2)
  expect(chunks.every((chunk) => chunk.length <= 4096 && chunk.startsWith("\x1b]508;t=update:f=1:i="))).toBe(true)
  expect(chunks.map((chunk) => Number(/:n=(\d+)/.exec(chunk)![1]))).toEqual(chunks.map((_, index) => index))
  expect(chunks.map((chunk) => chunk.includes(":m=1"))).toEqual(chunks.map((_, index) => index < chunks.length - 1))
  expect(updates()[0].nodes).toHaveLength(301)
})

test("passes on the actions an element listed, split anywhere", async () => {
  const { client, actions } = await started({ textActions: true })
  client.feed(demand)
  client.publish({
    root: {
      key: "root",
      role: "group",
      children: [
        { key: "go", role: "button", label: "Go", actions: ["click"], customActions: [{ id: 3, label: "Stage" }] },
        { key: "query", role: "searchbox", label: "Query", actions: ["set_value", "set_selection"] },
      ],
    },
  })
  const value = Buffer.from(JSON.stringify({ value: "naïve" })).toString("base64")
  const input =
    "abc\x1b[?508;4;0;2;1y\x1b[A\x1b[?508;4;0;2;2y\x1b[?508;4;0;2;12;3y\x1b[?508;4;0;9;1y" +
    `\x1b]508;t=action:node=3:do=set_value;${value}\x1b\\` +
    `\x1b]508;t=action:node=3:do=set_selection;${btoa('{"anchor":1,"focus":2}')}\x07`
  for (const character of input) expect(client.feed(character)).toBe(false)
  expect(actions).toEqual([
    { key: "go", name: "click" },
    { key: "go", name: "custom", customId: 3 },
    { key: "query", name: "set_value", value: "naïve" },
    { key: "query", name: "set_selection", selection: { anchor: 1, focus: 2 } },
  ])
})

test("says whether input was nothing but the protocol's", async () => {
  const { client } = await started()
  const own = [demand, demand + "\x1b[?508;3y", "\x1b[?2508;2$y", "\x1b[?508;9y", "\x1b]508;t=x;\x1b\\"]
  const others = [
    "",
    "j",
    `j${demand}`,
    `${demand}j`,
    `${demand}\x1b`,
    `${demand}j${demand}`,
    `\x1b${demand}`,
    "\x1b[?62;c",
    "\x1b[?2026;2$y",
    "\x1b]11;rgb:0/0/0\x07",
    "\x1b]508;t=x;\x1b[?62;c",
  ]
  for (const input of [...own, ...others]) {
    expect([input, client.feed(input)]).toEqual([input, own.includes(input)])
    client.feed("\x18")
  }
  // A sequence that was cut short doesn't get in the way of a whole one.
  client.feed("\x1b[?5")
  expect(client.feed(demand)).toBe(true)
})

test("announces only while something is listening", async () => {
  const { client, written } = await started()
  client.announce("Nobody")
  client.feed(demand)
  client.announce("Copied\n2 files")
  client.announce("Disk full", "assertive")
  const said = written.flatMap((data) => /t=announce;([^\x1b]*)/.exec(data)?.[1] ?? [])
  expect(said.map((payload) => JSON.parse(Buffer.from(payload, "base64").toString()))).toEqual([
    { text: "Copied 2 files", priority: "polite" },
    { text: "Disk full", priority: "assertive" },
  ])
})

test("reads up to the terminal's last reply before letting go of the terminal", async () => {
  const { client, written } = await started()
  client.feed(demand)
  await client.suspend()
  expect(written.slice(-2)).toEqual(["\x1b[?2508l", "\x1b[c"])
  client.feed(demand)
  expect(client.wanted).toBe(false)
  client.resume()
  expect(written.at(-1)).toBe("\x1b[?2508h\x1b[?2509h")
  client.feed(demand)
  expect(client.wanted).toBe(true)
})

test("waits for an answer to the query that's still on its way", async () => {
  const written: string[] = []
  const client = new Client({ name: "test", write: (data) => written.push(data) })
  client.start()
  expect(client.supported).toBe(undefined)
  let closed = false
  const closing = client.close().then(() => (closed = true))
  await Bun.sleep(5)
  expect(closed).toBe(false)
  client.feed("\x1b[?2508;2$y")
  await Bun.sleep(5)
  expect(closed).toBe(false)
  client.feed("\x1b[?62;22c")
  await closing
  expect(written).toEqual(["\x1b[?2508$p\x1b[c"])
})

test("waits for every answer when it's closed soon after starting", async () => {
  const written: string[] = []
  const client = new Client({ name: "test", write: (data) => written.push(data) })
  client.start()
  client.feed("\x1b[?2508;2$y")
  let closed = false
  const closing = client.close().then(() => (closed = true))
  expect(written.slice(1)).toEqual(["\x1b[?2508h", "\x1b[?2508l", "\x1b[c"])
  client.feed("\x1b[?62;22c")
  await Bun.sleep(5)
  expect(closed).toBe(false)
  client.feed("\x1b[?62;22c")
  await closing
})

test("leaves device attributes to a framework that fences queries itself", async () => {
  for (const supported of [true, false]) {
    const written: string[] = []
    const fenced: string[] = []
    const client: Client = new Client({
      name: "test",
      write: (data) => written.push(data),
      // The framework writes the query, then its own DA1, and resolves on the DA1 answer, which nothing else sees.
      fence: async (query) => {
        fenced.push(query)
        await Bun.sleep(1)
        if (query && supported) client.feed("\x1b[?2508;2$y")
        await Bun.sleep(1)
      },
    })
    client.start()
    await Bun.sleep(10)
    expect(client.supported).toBe(supported)
    const started = performance.now()
    await client.close()
    expect(performance.now() - started).toBeLessThan(500)
    expect(written).toEqual(supported ? ["\x1b[?2508h", "\x1b[?2508l"] : [])
    expect(fenced).toEqual(supported ? ["\x1b[?2508$p", ""] : ["\x1b[?2508$p"])
  }
})

test("cleans and cuts text, and keeps secrets", async () => {
  const { client, updates } = await started()
  client.feed(demand)
  const children: Element[] = [
    { role: "text", label: "a\x1b[31m\nb\ud800" },
    { role: "text", label: "é".repeat(2000) },
    { role: "code", value: "one\n\ttwo\r" },
    { role: "textbox", label: "Key", value: "hunter2", secret: true, selection: { anchor: 7, focus: 7 } },
    { role: "textbox", label: "Name", value: "👋 hi", selection: { anchor: 0, focus: 99 } },
  ]
  client.publish({ root: { role: "group", children } })
  const nodes = updates()[0].nodes.slice(1)
  expect(nodes[0].label).toBe("a [31m b\ufffd")
  expect(Buffer.byteLength(nodes[1].label)).toBeLessThanOrEqual(1024)
  expect(nodes[1].label).toEndWith("é…")
  expect(nodes[2].value).toBe("one\n\ttwo ")
  expect(nodes[3]).toEqual({ id: 5, role: "textbox", label: "Key", secret: true })
  expect(nodes[4].selection).toEqual({ anchor: 0, focus: 4 })
  expect(codePointOffset("👋 hi", 3)).toBe(2)
  expect(stringIndex("👋 hi", 2)).toBe(3)
})

test("keeps a password marked with the old name secret", () => {
  const password = { role: "textbox" as const, label: "Key", value: "hunter2", protected: true }
  // @ts-expect-error: the old name is refused in an object made earlier too
  const element: Element = password
  // @ts-expect-error: and in a list made from other values
  const root: Element = { role: "group", children: ["Key"].map((label) => ({ ...password, label })) }
  expect(format({ root: element })).toBe('textbox "Key" value="" secret')
  expect(format({ root })).toBe('group\n  textbox "Key" value="" secret')
})

test("says why a tree can't be sent", async () => {
  const { client, updates } = await started()
  client.feed(demand)
  const deep = Array.from({ length: 70 }).reduce<Element>((child) => ({ role: "group", children: [child] }), {
    role: "text",
  })
  const code = (tree: Tree) => {
    const error = client.publish(tree)
    expect(error).toBeInstanceOf(TreeError)
    return error?.code
  }
  const numbered = (length: number) => list(...Array.from({ length }, (_, index) => `${index}`))
  expect(code({ root: deep })).toBe("too-deep")
  expect(code(numbered(2001))).toBe("too-many-children")
  expect(code(numbered(2000))).toBe("too-many-nodes")
  const big: Element = { role: "code", value: "x".repeat(16 * 1024) }
  expect(code({ root: { role: "group", children: Array.from({ length: 20 }, () => big) } })).toBe("too-large")
  expect(updates()).toEqual([])
  expect(client.publish(list("a"))).toBe(undefined)
  expect(updates()).toHaveLength(1)
})

test("names an element after its place if its key is already taken", async () => {
  const { client, updates, actions } = await started()
  client.feed(demand)
  expect(client.publish(list("a", "b", "a"))).toBe(undefined)
  expect(updates()[0].nodes.map((node: { label: string }) => node.label)).toEqual(["Files", "a", "b", "a"])
  expect(updates()[0].focus).toBe(2)
  client.publish(list("a", "b", "a"))
  expect(updates()).toHaveLength(1)
  client.feed("\x1b[?508;4;0;2;1y\x1b[?508;4;0;4;1y")
  expect(actions.map((action) => action.key)).toEqual(["a", "list\0/2"])
})

test("sends only numbers that terminals take", async () => {
  const { client, updates } = await started()
  client.feed(demand)
  const children: Element[] = [
    { role: "progressbar", num: NaN, min: -Infinity, max: Infinity, step: NaN, bounds: { col: 0.5, row: -1, cols: 3, rows: 2 } },
    { role: "option", pos: 1.5, size: -3, level: Infinity, row: -1, col: 2.5, bounds: { col: 0, row: NaN, cols: 1, rows: 1 } },
    { role: "slider", num: -0.5, min: -1, max: 1, step: 0.1, bounds: { col: 2, row: 1, cols: 10, rows: 1 }, row: 0 },
    { role: "textbox", value: "ab", selection: { anchor: NaN, focus: 1 } },
  ]
  client.publish({ root: { role: "group", children }, region: { rows: 4.5, cursor: -1 } })
  const [{ region, nodes }] = updates()
  expect(region).toEqual({ rows: 4 })
  expect(nodes.slice(1)).toEqual([
    { id: 2, role: "progressbar", bounds: [0, 0, 4, 1] },
    { id: 3, role: "option", pos: 1, col: 2 },
    { id: 4, role: "slider", num: -0.5, min: -1, max: 1, step: 0.1, bounds: [2, 1, 10, 1], row: 0 },
    { id: 5, role: "textbox", value: "ab" },
  ])

  // More rows than a terminal can have is no region.
  client.publish({ root: { role: "group" }, region: { rows: 65536 } })
  expect(updates().at(-1).region).toBeNull()
})

test("sends an empty value, which isn't the same as none", async () => {
  const { client, updates } = await started()
  client.feed(demand)
  client.publish({ root: { role: "group", children: [{ role: "textbox", value: "" }, { role: "textbox" }] } })
  expect(updates()[0].nodes.slice(1)).toEqual([
    { id: 2, role: "textbox", value: "" },
    { id: 3, role: "textbox" },
  ])
})

test("takes control characters out of values set from outside", async () => {
  const { client, actions } = await started({ textActions: true })
  client.feed(demand)
  const field = (multiline: boolean): Element => ({ role: "textbox", multiline, actions: ["set_value"] })
  client.publish({ root: { role: "group", children: [field(false), field(true)] } })
  const value = Buffer.from(JSON.stringify({ value: "ls\n\t\x1b[2J\x9brm\r" })).toString("base64")
  for (const node of [2, 3]) client.feed(`\x1b]508;t=action:node=${node}:do=set_value;${value}\x1b\\`)
  expect(actions.map((action) => action.name === "set_value" && action.value)).toEqual(["ls[2Jrm", "ls\n\t[2Jrm"])
})

test("isn't put off by an answer to someone else's device attributes request", async () => {
  const written: string[] = []
  const client = new Client({ name: "test", write: (data) => written.push(data) })
  client.start()
  client.feed("\x1b[?62;22c")
  expect(client.supported).toBe(false)
  client.feed("\x1b[?2508;2$y")
  expect(client.supported).toBe(true)
  expect(written.at(-1)).toBe("\x1b[?2508h")
  // The answer to this client's own request is still to come, so it isn't the one to wait for.
  let closed = false
  const closing = client.close().then(() => (closed = true))
  client.feed("\x1b[?62;22c")
  await Bun.sleep(5)
  expect(closed).toBe(false)
  client.feed("\x1b[?62;22c")
  await closing
})

test("writes a tree out for tests", () => {
  expect(format(list("a", "b"))).toBe('listbox "Files"\n  option "a" [click] *\n  option "b" [click]')
  // Empty text is no key and no focus.
  expect(format({ root: { key: "", role: "text" }, focus: "" })).toBe("text")
})

test("counts a repeated demand for one update once", async () => {
  const { client, updates } = await started()
  client.feed(demand)
  client.publish(list("a", "x", "y"))
  client.publish(list("b", "x", "y"))
  for (let i = 0; i < 4; i++) client.feed("\x1b[?508;2;1y")
  client.publish(list("a", "x", "y"))
  client.publish(list("b", "x", "y"))
  expect(updates().map((update) => Boolean(update.full))).toEqual([true, false, true, false])
})

test("forgets the ids of elements that are gone", () => {
  const compiler = new Compiler()
  const compile = (label: number) => compiler.compile(list("kept", String(label)), 2000)
  const first = compile(0)
  for (let label = 1; label < 6000; label++) compile(label)
  const last = compile(0)
  const ids = [...last.nodes.keys()]
  expect(ids.slice(0, 2)).toEqual([...first.nodes.keys()].slice(0, 2))
  // Its old id was forgotten along the way.
  expect(ids[2]).toBeGreaterThan(6000)
})

test("stops waiting for a terminal that never answers", async () => {
  const client = new Client({ name: "test", write: () => {} })
  client.start()
  const start = performance.now()
  await client.close()
  const waited = performance.now() - start
  expect(waited).toBeGreaterThan(900)
  expect(waited).toBeLessThan(4000)
})

test("clears the tree until the next one", async () => {
  const { client, written, updates } = await started()
  const clears = () => written.filter((data) => data === "\x1b]508;t=clear\x1b\\").length
  client.feed(demand)
  client.clear() // there's no tree yet
  expect(clears()).toBe(0)
  client.publish(list("a", "x", "y"))
  client.publish(list("b", "x", "y"))
  client.feed(demand) // the terminal still has the old one
  client.clear()
  client.clear()
  expect(clears()).toBe(1)
  expect(client.wanted).toBe(true)
  client.publish(list("b", "x", "y"))
  expect(updates().map((update) => Boolean(update.full))).toEqual([true, false, true])
  client.feed("\x1b[?508;3y")
  client.clear() // no one wants trees
  await client.suspend()
  client.resume()
  client.feed(demand)
  client.clear() // a new session has none
  expect(clears()).toBe(1)
})

test("runs an element's own code on an action", async () => {
  const { client, actions, written } = await started()
  const ran: string[] = []
  const tree = (name: string, listed: Element["actions"] = ["click"]): Tree => ({
    root: {
      role: "group",
      children: [
        { key: "a", role: "button", label: "A", actions: listed, onAction: (action) => ran.push(`${name} ${action.name}`) },
        { key: "b", role: "button", label: "B", actions: ["click"] },
      ],
    },
  })
  client.feed(demand)
  client.publish(tree("old"))
  client.feed("\x1b[?508;4;0;2;1y\x1b[?508;4;0;3;1y")
  expect(actions.map((action) => action.key)).toEqual(["a", "b"])
  expect(ran).toEqual([])
  const [a, b] = actions as [Action, Action]
  expect([client.handle(a), client.handle(b)]).toEqual([true, false])
  // Nothing visible is different, so nothing is sent, but the code is new.
  const sent = written.length
  client.publish(tree("new"))
  expect(written.length).toBe(sent)
  client.handle(a)
  // It works between the terminal asking for a whole tree and getting it.
  client.feed("\x1b[?508;2;1y")
  client.handle(a)
  expect(ran).toEqual(["old click", "new click", "new click"])
  // What isn't offered any more, or is gone, does nothing.
  client.publish(tree("new", ["focus"]))
  expect(client.handle(a)).toBe(false)
  client.publish(list("b"))
  expect(client.handle(a)).toBe(false)
  client.publish(tree("new"))
  client.clear()
  expect(client.handle(a)).toBe(false)
  expect(ran.length).toBe(3)
  expect(written.join("")).not.toContain("onAction")
})

test("runs the code of an element whose key was taken", async () => {
  const ran: number[] = []
  const { client, updates } = await started({ onAction: (action) => client.handle(action) })
  const button = (n: number): Element => ({ key: "same", role: "button", actions: ["click"], onAction: () => ran.push(n) })
  client.feed(demand)
  client.publish({ root: { key: "root", role: "group", children: [button(1), button(2)] } })
  const [root] = updates().at(-1).nodes.filter((node: { role: string }) => node.role === "group")
  for (const id of root.children) client.feed(`\x1b[?508;4;0;${id};1y`)
  expect(ran).toEqual([1, 2])
})
