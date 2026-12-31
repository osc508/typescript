import { expect, test } from "bun:test"
import { Client } from "../src/index.ts"
import { drainSync } from "../src/exit.ts"

test("knows when the terminal has answered everything", async () => {
  const client = new Client({ name: "test", write: () => {} })
  expect(client.drained).toBe(true)
  client.start()
  expect(client.drained).toBe(false)
  client.feed("\x1b[?2508;2$y\x1b[?62;22c")
  expect(client.drained).toBe(true)
  const closed = client.close()
  expect(client.drained).toBe(false)
  client.feed("\x1b[?508;3y")
  expect(client.drained).toBe(false)
  client.feed("\x1b[?62;22c")
  expect(client.drained).toBe(true)
  await closed
})

test("doesn't wait if there's nothing to wait for", () => {
  expect(drainSync(new Client({ name: "test", write: () => {} }))).toBe(true)
})

test.skipIf(process.platform === "win32")("reads the terminal's last messages while exiting", async () => {
  let output = ""
  let answered = 0
  const program = Bun.spawn([process.execPath, `${import.meta.dir}/exit.program.ts`], {
    terminal: {
      data(terminal, data) {
        output += Buffer.from(data).toString()
        const asked = output.split("\x1b[c").length - 1
        if (asked === answered) return
        answered = asked
        // The last answer takes a while, as over a slow connection.
        if (asked === 1) terminal.write("\x1b[?2508;2$y\x1b[?62;22c")
        else setTimeout(() => terminal.write("\x1b[?508;2y\x1b[?62;22c"), 50)
      },
    },
  })
  expect(await program.exited).toBe(0)
  expect(output).toContain("before: false, after: true")
})
