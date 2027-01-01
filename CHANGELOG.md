# Changelog

The protocol is a draft, so expect breaking changes in 0.x releases.

## [0.5.1](https://github.com/osc508/typescript/releases/tag/v0.5.1) - 2027-01-01

- `orientation` on an element says that it runs another way than is usual for its role, such as `"vertical"` on a slider that goes up and down. It tells people which arrow keys to press. `format` writes it as `orientation=vertical`. `TestTerminal` has it too. It needs a terminal that follows draft 0.3.28, and others ignore it.

## [0.5.0](https://github.com/osc508/typescript/releases/tag/v0.5.0) - 2026-12-31

- **Breaking:** `hidden` on an element is gone, and the spec no longer has it. Leave the element out of the tree instead, which does the same and sends less. `TestTerminal` no longer treats such elements differently.
- `connectList` connects a text field to the list that it filters, and says where the focus belongs: on the field while the user types, and on an item once they've gone to it. Programs did this by hand before, and it's easy to get wrong.
- An element can carry the code that runs when someone acts on it, in `onAction`. `client.handle(action)` runs it, from the client's own `onAction`. It goes by the newest tree, so an action for something that's gone does nothing. Programs kept a table from keys to code for this. A client's `onAction` without it still works as before.
- `hasPopup` on an element says that it opens a menu, listbox, tree, grid or dialog, such as `"menu"` on a button that opens a menu. Without it, screen readers don't say that there's a menu. `format` writes it as `has_popup=menu`. `TestTerminal` has it too. It needs a terminal that follows the next draft of the spec, and others ignore it.
- `oneLine` makes text one line for a label: it takes out colors and other escape sequences, box drawing, spinners and the spaces that line things up. `splitText` splits text that's too long for one label or announcement, at line ends or spaces, where it would be cut off otherwise. Neither happens by itself, because indentation means something in code.
- `caret` describes a caret from its index into a string, which took two calls of `codePointOffset`.
- `drainSync` in `osc508/exit` waits for the terminal's last messages in a program that exits at once, such as with `process.exit()`, when `await client.close()` can't. Without it, those messages can show up in the shell as if the user had typed them. `client.drained` says whether there are any left to come.
- The documentation says which roles can be required and disabled, and that "mixed" is only for check boxes and menu items that work like them.

## [0.4.1](https://github.com/osc508/typescript/releases/tag/v0.4.1) - 2026-12-31

- `hidden` on an element keeps it, and everything inside it, from screen readers. Leaving the element out does the same and sends less, so use it only where that's hard. `TestTerminal` treats it as a real terminal does.
- `TestTerminal`, from `osc508/testing`, is a pretend terminal with a screen reader attached. It answers your program, keeps the tree that your program sends, and acts on elements, so tests can go through your program's real output and input.
- `clipBounds` cuts bounds to the screen or a pane, and gives `undefined` if nothing of them is left. `unionBounds` is the smallest rectangle around two. Programs did this by hand before.

## [0.4.0](https://github.com/osc508/typescript/releases/tag/v0.4.0) - 2026-12-29

- **Update this together with your terminal.** The terminal now gives each session a key, and ignores sequences that don't repeat it. The library does that for you, and your code doesn't change. Programs built with earlier versions are read as plain text in terminals that follow this draft, and this version still works in terminals from before it.
- **Security:** Text printed in the terminal could give a screen reader a false description of the screen. It couldn't run commands. Update Ectoplasm, and update fzf, lazygit and OpenCode at the same time, or they'll be read as plain text.

It follows [draft 0.3.25 of the spec](https://osc508.github.io/specification/0.3.25/).

## [0.3.0](https://github.com/osc508/typescript/releases/tag/v0.3.0) - 2026-12-29

- **Breaking:** `protected` on an element is now `secret`, and so is the field that's sent and the word `format` writes. A terminal that only knows `protected` presents the field as an ordinary one, but its value still isn't sent. TypeScript refuses the old name everywhere. In plain JavaScript there's no error, but an element with `protected` is still treated as secret, so the password isn't sent.
- **Breaking:** the active descendant is sent as `active_descendant` instead of `active`, and the selection as `selection` instead of `sel`. Your code doesn't change, but a terminal that only knows the old names ignores the new ones.

It follows [draft 0.3.22 of the spec](https://osc508.github.io/specification/0.3.22/).

## [0.2.0](https://github.com/osc508/typescript/releases/tag/v0.2.0) - 2026-12-26

- **Breaking:** an element's `bounds` are an object with `col`, `row`, `cols` and `rows`, instead of an array. Change `[2, 0, 10, 1]` to `{ col: 2, row: 0, cols: 10, rows: 1 }`.
- **Breaking:** `TreeError` no longer has the code `duplicate-key`. Nothing has used it since 0.1.1.
- A region of more than 65535 rows isn't sent, because terminals ignore it.
- `format` no longer marks an element with an empty key as focused when the focus is empty too.

It follows [draft 0.3.19 of the spec](https://osc508.github.io/specification/0.3.19/).

## [0.1.2](https://github.com/osc508/typescript/releases/tag/v0.1.2) - 2026-12-23

- A terminal that asked again about the same rejected update was counted each time, so after a few retries your program could end up sending its whole tree every time. It counts once now.
- `Client.clear` is new. It says that there's no tree right now, such as on a screen your program can't describe yet, without ending the session.
- Regions without rows and cursors outside the region aren't sent.
- Actions with invalid text or negative offsets are ignored, instead of being passed on.
- `format` writes the tree as it's sent, and includes `num`. Tests that compare its output may need updating.
- Actions for ids that no element can have are ignored. Some used to reach the wrong element.

It follows [draft 0.3.18 of the spec](https://osc508.github.io/specification/0.3.18/).

## [0.1.1](https://github.com/osc508/typescript/releases/tag/v0.1.1) - 2026-12-22

- `publish` returns a `TreeError` instead of throwing it, so a mistake in a tree doesn't stop your program. If you catch the error now, check the returned value instead.
- Two elements with the same key are no longer an error. The second one is named after its place in the tree, so the rest of the tree still gets through.
- The client no longer decides that the terminal doesn't support OSC 508 when a reply to someone else's request arrives first.
- `suspend` and `close` wait for every reply that's still to come, so none of them end up in the shell.
- Numbers that terminals refuse are left out or rounded, such as NaN and fractional positions.
- Empty values are sent.
- Text that a screen reader or agent puts in a field no longer has control characters in it. Line breaks and tabs stay if the field is multiline.

It follows [draft 0.3.13 of the spec](https://osc508.github.io/specification/0.3.13/).

## [0.1.0](https://github.com/osc508/typescript/releases/tag/v0.1.0) - 2026-12-22

The first release. It follows [draft 0.3.12 of the spec](https://osc508.github.io/specification/0.3.12/).
