# osc508 for TypeScript

The program side of [OSC 508](https://osc508.github.io), the Semantic Tree
Protocol, for TypeScript TUIs on Bun and Node. It follows draft 0.3.5.

A program describes its interface as a tree of controls after each frame. The
library gives them stable ids, sends only what changed, answers each
terminal's requests for a whole tree, and passes back the actions that screen
readers and agents ask for. It has no dependencies, and doesn't know about any
TUI framework.

```ts
import { Auto, Client, InBand, Socket } from "osc508"

const inBand = new InBand({ write: (data) => terminal.write(data), textActions: true })
const client = new Client({
  name: "myapp",
  transport: new Auto(inBand, new Socket({ name: "myapp" })),
  onDemand: () => app.redraw(),
  onAction: (action) => app.post(() => app.act(action)),
})
input.on("sequence", (sequence) => inBand.receive(sequence) || app.key(sequence))
client.start()

// After each frame:
if (client.wanted) {
  client.publish({
    root: {
      key: "files",
      role: "listbox",
      label: "Files",
      children: [
        {
          key: "file:main.ts",
          role: "option",
          label: "main.ts, modified",
          selected: true,
          pos: 1,
          size: 1,
          actions: ["click"],
        },
      ],
    },
    focus: "file:main.ts",
  })
}

// Before handing the terminal to another program, and before exiting:
await client.suspend() // then client.resume()
await client.close()
```

## Transports

- `InBand` uses escape sequences on the terminal itself. Give it a `write`
  that keeps each call whole among the program's own output, and pass what
  the program reads to `feed`, or whole sequences to `receive`, which says
  whether a sequence was the protocol's. If the framework asks for device
  attributes itself and takes the answers, give it a `fence` that sends a
  query followed by the framework's own request and resolves on its answer
  (OpenTUI's `renderer.fenceTerminal`). Without one, `skipDeviceAttributes`
  decides support by timeout alone.
- `Socket` connects to every terminal's socket in the per-user directory
  (§10), and to `OSC508_SOCKET`. Each terminal gets a session of its own. It
  also finds the single `socket` path of drafts up to 0.3.2.
- `Auto` asks the terminal, and falls back to another transport.

`suspend` and `close` read the terminal's last replies before they resolve, so
nothing meant for the program reaches the shell (§6.6).

`format` writes a tree out for snapshot tests (§12.5). Nothing in the library
logs what a tree says.

## Tests

```
bun test
bun run typecheck
```
