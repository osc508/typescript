# OSC 508 for TypeScript

[OSC 508](https://osc508.github.io) is a draft escape sequence protocol that
lets a terminal program describe its interface using semantics similar to ARIA
alongside each frame it draws. OSC 508 support gives assistive technology such
as screen readers access to a semantic tree representation of the UI instead of
a grid of characters.

This library adds OSC 508 support to terminal programs written in TypeScript or
JavaScript, on Bun or Node. After each frame, give it an accessibility tree that
describes what's on screen. It sends the terminal only what changed, sends the
whole tree again when the terminal asks, and passes user actions, such as
clicks, back to the program. It has no dependencies, and works with any TUI
framework. It follows [draft 0.3.26 of the
spec](https://osc508.github.io/specification/0.3.26/).

```sh
npm install osc508
```

The protocol is a draft, so expect breaking changes in 0.x releases.

The [API documentation](https://osc508.github.io/libraries/typescript/latest/) covers every type.

```ts
import { Client } from "osc508"

const client = new Client({
  name: "myapp",
  write: (data) => terminal.write(data), // has to keep each call whole
  onDemand: () => app.redraw(),
  onAction: (action) => app.post(() => client.handle(action)),
})
client.start()

// For everything the program reads from the terminal:
client.feed(input)

// After each frame:
if (client.wanted) {
  const error = client.publish({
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
          onAction: () => app.open("main.ts"),
        },
      ],
    },
    focus: "file:main.ts",
  })
  if (error) logError(error)
}

// Before handing the terminal to another program, and before exiting:
await client.suspend() // then client.resume()
await client.close()
```

## Handling input

Pass everything your program reads from the terminal through `client.feed`
before you handle it yourself.

OSC 508 is two-way, so the terminal sends messages back to your program. They
arrive mixed in with key presses. The client needs to see them to know when to
send the accessibility tree, and when the user has clicked something.

`feed` returns `true` when the input was for the client, so your own input
handling can skip it:

```ts
const input = readInput()

if (!client.feed(input)) {
  // Not an OSC 508 message, so handle it as usual.
  handleKey(input)
}
```

## Opening other programs and exiting

Some programs hand the terminal over to another one for a while, such as when
lazygit opens your editor to write a commit message. Tell the client before you
do that, and again when you're back:

```ts
await client.suspend()
await openEditor()
client.resume()
```

While the client is suspended, the terminal stops showing your program's
accessibility tree and stops sending it messages. Without this, a screen reader
could keep describing your program while the editor is open, and leftover OSC
508 messages could end up in the editor as if the user had typed them.

Before your program exits, call `await client.close()`, which does the same
cleanup.

`suspend` and `close` wait for the terminal's last messages. That's usually
instant, but can take up to a second. Keep passing input to `client.feed` until
they've finished.

If your program can end at once, such as with `process.exit()`, nothing can wait
by then. `drainSync` reads the last messages anyway:

```ts
import { drainSync } from "osc508/exit"

process.on("exit", () => {
  void client.close()
  drainSync(client)
})
```

## Testing

`TestTerminal` is a pretend terminal with a screen reader attached. Give it what
your program writes, and give your program what it sends. Your test can then
read the tree, and act on it as a screen reader would:

```ts
import { TestTerminal } from "osc508/testing"

const terminal = new TestTerminal({ send: (data) => stdin.write(data) })
stdout.on("data", (data) => terminal.write(data))
startApp({ stdin, stdout })
await settled() // however your tests wait for the program

expect(terminal.focused?.label).toBe("main.ts")
terminal.act(terminal.find("option", "README.md"), "click")
await settled()
expect(terminal.find("status").value).toBe("Opened README.md")
```

`terminal.format()` gives the whole tree as text, for snapshots. To test only the
tree that you build, without a terminal, use `format` from `osc508`.
