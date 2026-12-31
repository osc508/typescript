// A program that exits at once, for exit.test.ts to run in a terminal of its own.
import { Client } from "../src/index.ts"
import { drainSync } from "../src/exit.ts"

const client = new Client({ name: "exit", write: (data) => void process.stdout.write(data) })
process.stdin.setRawMode(true)
process.stdin.on("data", (data) => {
  client.feed(data.toString())
  if (client.supported) process.exit()
})
process.on("exit", () => {
  void client.close()
  const before = client.drained
  process.stdout.write(`before: ${before}, after: ${drainSync(client)}\n`)
})
client.start()
