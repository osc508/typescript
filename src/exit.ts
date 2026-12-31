import { closeSync, constants, openSync, readSync } from "node:fs"
import type { Client } from "./client.ts"

/**
 * Waits for the terminal's last messages without letting anything else run, for a program that's on its way out, such as
 * in a handler of `process`'s `exit` event, when nothing asynchronous runs any more. Without it, those messages show up in
 * the shell as if the user had typed them (§6.6). Where the program can still wait, `await client.close()` does the same.
 *
 * Call it after `client.close()` or `client.suspend()`, while the terminal is still in raw mode:
 *
 * ```ts
 * process.on("exit", () => {
 *   void client.close()
 *   drainSync(client)
 * })
 * ```
 *
 * It reads the terminal itself, passes that to {@link Client.feed} and drops the rest, for up to `timeout` milliseconds. It
 * returns whether the terminal has sent everything. It does nothing on Windows. Don't use it with the `fence` option,
 * because only the framework can tell when that has been answered.
 */
export function drainSync(client: Client, timeout = 1000): boolean {
  if (client.drained) return true
  let terminal: number
  try {
    // Opened again, because reads from stdin may block.
    terminal = openSync("/dev/tty", constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOCTTY)
  } catch {
    return false
  }
  const buffer = Buffer.alloc(4096)
  const sleeper = new Int32Array(new SharedArrayBuffer(4))
  const deadline = performance.now() + timeout
  try {
    while (!client.drained && performance.now() < deadline) {
      let length = 0
      try {
        length = readSync(terminal, buffer)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EAGAIN") break
      }
      if (length > 0) client.feed(buffer.toString("latin1", 0, length))
      else Atomics.wait(sleeper, 0, 0, 5)
    }
  } finally {
    closeSync(terminal)
  }
  return client.drained
}
