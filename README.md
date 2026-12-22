# osc508 for TypeScript

The program side of [OSC 508](https://osc508.github.io), the Semantic Tree
Protocol, for TypeScript TUIs on Bun and Node. It follows draft 0.3.12 of
[the specification](https://osc508.github.io/spec/).

A program describes its interface as a tree of controls after each frame. The
library gives them stable ids, sends only what changed, answers the
terminal's requests for a whole tree, and passes back the actions that screen
readers and agents ask for. It has no dependencies, and doesn't know about any
TUI framework.

```sh
npm install osc508
```

The protocol is a draft, so expect breaking changes in 0.x releases.

```ts
import { Client, InBand } from "osc508"

const inBand = new InBand({ write: (data) => terminal.write(data), textActions: true })
const client = new Client({
  name: "myapp",
  transport: inBand,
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

## Hearing the terminal

Everything travels in-band: `InBand` uses escape sequences on the terminal
itself. Give it a `write` that keeps each call whole among the program's own
output, and pass what the program reads to `feed`, or whole sequences to
`receive`, which says whether a sequence was the protocol's. If the framework
asks for device attributes itself and takes the answers, give it a `fence` that
sends a query followed by the framework's own request and resolves on its
answer (OpenTUI's `renderer.fenceTerminal`). Without one,
`skipDeviceAttributes` decides support by timeout alone.

## Suspending and exiting

Call `suspend` before handing the terminal to another program, such as an editor,
and `resume` afterwards. Call `close` before exiting. `suspend` and `close` read
the terminal's last replies before they resolve, for up to a second, so keep
passing input on until they do. Then nothing meant for the program reaches the
shell (§6.6).

## Testing a program

`format` writes a tree out for snapshot tests (§11.5). Nothing in the library
logs what a tree says.

## Bun and Node

The package has JavaScript for Node 22 and later, and types. Bun runs the
TypeScript sources as they are. In a checkout, build the JavaScript into `dist`
first:

```
bun run build
```

## Tests

```
bun test
bun run typecheck
```
