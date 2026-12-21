import { afterEach, expect, test } from "bun:test"
import { Client, codePointOffset, format, InBand, stringIndex } from "../src/index.ts"
import type { Action, Element, Tree } from "../src/index.ts"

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

/** A terminal at the other end of escape sequences. */
function terminal(options: { supported?: boolean; textActions?: boolean; skipDeviceAttributes?: boolean } = {}) {
  const written: string[] = []
  const inBand = new InBand({
    timeout: 50,
    textActions: options.textActions,
    skipDeviceAttributes: options.skipDeviceAttributes,
    write: (data) => {
      written.push(data)
      if (data.includes("\x1b[?2508$p") && options.supported !== false) reply("\x1b[?2508;2$y")
      if (data.includes("\x1b[c")) reply("\x1b[?62;22c")
    },
  })
  const reply = (data: string) => queueMicrotask(() => inBand.feed(data))
  const updates = () => {
    const chunks = written.flatMap((data) => [...data.matchAll(/\x1b\]508;([^;]*);([^\x1b]*)\x1b\\/g)])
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
  return { inBand, written, updates }
}

const settle = () => Bun.sleep(1)

async function started(options: Parameters<typeof terminal>[0] = {}) {
  const term = terminal(options)
  const actions: Action[] = []
  const client = new Client({ name: "test", transport: term.inBand, onAction: (action) => actions.push(action) })
  client.start()
  await settle()
  cleanups.push(() => client.close())
  return { ...term, client, actions }
}

test("sends nothing but the query to a terminal that doesn't know the protocol", async () => {
  const { client, written, inBand } = await started({ supported: false })
  inBand.feed("\x1b[?508;2y")
  client.publish(list("a"))
  expect(written).toEqual(["\x1b[?2508$p\x1b[c"])
  expect(client.wanted).toBe(false)
})

test("sends a full tree on demand, then only what changed", async () => {
  const { client, written, updates, inBand } = await started({ textActions: true })
  expect(written[1]).toBe("\x1b[?2508h\x1b[?2509h\x1b[?2510h")
  client.publish(list("a", "b"))
  expect(updates()).toEqual([])

  inBand.feed("\x1b[?508;1;1;4;1024;10000;7y\x1b[?508;2y")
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
  const { client, updates, inBand } = await started()
  const many = (label: string) => list("a", "b", "c", "d", label)
  for (let round = 0; round < 5; round++) {
    inBand.feed(round === 0 ? "\x1b[?508;2y" : "\x1b[?508;2;1y")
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
  inBand.feed("\x1b[?508;3y")
  expect(client.wanted).toBe(false)
})

test("doesn't count consumers attaching against incremental updates", async () => {
  const { client, updates, inBand } = await started()
  const many = (label: string) => list("a", "b", "c", "d", label)
  for (let round = 0; round < 5; round++) {
    inBand.feed("\x1b[?508;2y")
    client.publish(many(`x${round}`))
    client.publish(many(`y${round}`))
  }
  expect(updates().map((update) => Boolean(update.full))).toEqual(Array.from({ length: 10 }, (_, i) => i % 2 === 0))
})

test("numbers the chunks of a long message, and keeps each within the limit", async () => {
  const { client, written, updates, inBand } = await started()
  inBand.feed("\x1b[?508;2y")
  client.publish(list(...Array.from({ length: 300 }, (_, index) => `file number ${index}`)))
  const chunks = written.filter((data) => data.includes("t=update"))
  expect(chunks.length).toBeGreaterThan(2)
  expect(chunks.every((chunk) => chunk.length <= 4096 && chunk.startsWith("\x1b]508;t=update:f=1:i="))).toBe(true)
  expect(chunks.map((chunk) => Number(/:n=(\d+)/.exec(chunk)![1]))).toEqual(chunks.map((_, index) => index))
  expect(chunks.map((chunk) => chunk.includes(":m=1"))).toEqual(chunks.map((_, index) => index < chunks.length - 1))
  expect(updates()[0].nodes).toHaveLength(301)
})

test("passes on the actions an element listed, split anywhere", async () => {
  const { client, actions, inBand } = await started({ textActions: true })
  inBand.feed("\x1b[?508;2y")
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
  for (const character of input) inBand.feed(character)
  expect(actions).toEqual([
    { key: "go", name: "click" },
    { key: "go", name: "custom", id: 3 },
    { key: "query", name: "set_value", value: "naïve" },
    { key: "query", name: "set_selection", selection: { anchor: 1, focus: 2 } },
  ])
})

test("reads up to the terminal's last reply before letting go of the terminal", async () => {
  for (const skipDeviceAttributes of [false, true]) {
    const { client, written, inBand } = await started({ skipDeviceAttributes })
    inBand.feed("\x1b[?508;2y")
    await client.suspend()
    expect(written.slice(-2)).toEqual(["\x1b[?2508l", skipDeviceAttributes ? "\x1b[?2508$p" : "\x1b[c"])
    inBand.feed("\x1b[?508;2y")
    expect(client.wanted).toBe(false)
    client.resume()
    expect(written.at(-1)).toBe("\x1b[?2508h\x1b[?2509h")
    inBand.feed("\x1b[?508;2y")
    expect(client.wanted).toBe(true)
  }
})

test("leaves device attributes to a framework that fences queries itself", async () => {
  for (const supported of [true, false]) {
    const written: string[] = []
    const fenced: string[] = []
    let suspended = false
    const inBand: InBand = new InBand({
      timeout: 1000,
      write: (data) => written.push(data),
      // The framework writes the query, then its own DA1, and resolves on the DA1 answer, which nothing else sees.
      fence: async (query) => {
        fenced.push(query)
        await Bun.sleep(1)
        if (query && supported) inBand.receive("\x1b[?2508;2$y")
        if (!query && !suspended) throw new Error("drained before the reset")
        await Bun.sleep(1)
      },
    })
    const client = new Client({ name: "test", transport: inBand })
    client.start()
    expect(await inBand.supported).toBe(supported)
    expect(written.some((data) => data.includes("\x1b[c"))).toBe(false)
    if (!supported) {
      expect(fenced).toEqual(["\x1b[?2508$p"])
      await client.close()
      continue
    }
    suspended = true
    const started = performance.now()
    await client.suspend()
    expect(performance.now() - started).toBeLessThan(500)
    expect(written.at(-1)).toBe("\x1b[?2508l")
    expect(fenced).toEqual(["\x1b[?2508$p", ""])
    await client.close()
  }
})

test("cleans and cuts text, and keeps secrets", async () => {
  const { client, updates, inBand } = await started()
  inBand.feed("\x1b[?508;2y")
  const children: Element[] = [
    { role: "text", label: "a\x1b[31m\nb\ud800" },
    { role: "text", label: "é".repeat(2000) },
    { role: "code", value: "one\n\ttwo\r" },
    { role: "textbox", label: "Key", value: "hunter2", protected: true, selection: { anchor: 7, focus: 7 } },
    { role: "textbox", label: "Name", value: "👋 hi", selection: { anchor: 0, focus: 99 } },
  ]
  client.publish({ root: { role: "group", children } })
  const nodes = updates()[0].nodes.slice(1)
  expect(nodes[0].label).toBe("a [31m b\ufffd")
  expect(Buffer.byteLength(nodes[1].label)).toBeLessThanOrEqual(1024)
  expect(nodes[1].label).toEndWith("é…")
  expect(nodes[2].value).toBe("one\n\ttwo ")
  expect(nodes[3]).toEqual({ id: 5, role: "textbox", label: "Key", protected: true })
  expect(nodes[4].sel).toEqual({ anchor: 0, focus: 4 })
  expect(codePointOffset("👋 hi", 3)).toBe(2)
  expect(stringIndex("👋 hi", 2)).toBe(3)
})

test("says why a tree can't be sent", async () => {
  const { client, updates, inBand } = await started()
  inBand.feed("\x1b[?508;2y")
  const deep = Array.from({ length: 70 }).reduce<Element>((child) => ({ role: "group", children: [child] }), {
    role: "text",
  })
  expect(client.publish({ root: deep })).toBe("too-deep")
  expect(client.publish(list(...Array.from({ length: 2001 }, (_, index) => `${index}`)))).toBe("too-many-children")
  expect(client.publish(list(...Array.from({ length: 2000 }, (_, index) => `${index}`)))).toBe("too-many-nodes")
  const big: Element = { role: "code", value: "x".repeat(16 * 1024) }
  expect(client.publish({ root: { role: "group", children: Array.from({ length: 20 }, () => big) } })).toBe("too-large")
  expect(updates()).toEqual([])
})

test("writes a tree out for tests", () => {
  expect(format(list("a", "b"))).toBe('listbox "Files"\n  option "a" [click] *\n  option "b" [click]')
})
