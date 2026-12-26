# pi-freehand

Makes [pi](https://pi.dev) work the way [Microsoft Freehand](https://github.com/microsoft/FreeHand) does: a short prompt, one `bash` tool, and a transcript the model edits itself. pi's UI, sessions, slash commands, skills and plugins stay.

## Install

```sh
pi install git:git@github.com:teddytennant/pi-freehand
```

It is on as soon as it's installed. `/freehand off` puts pi's own prompt and file tools back, `/freehand on` returns, and `/freehand status` prints the transcript path.

## What changes

- pi's read, edit, write, grep, find and ls tools go away. Tools from plugins and MCP servers stay.
- pi's default prompt is replaced with Freehand's. AGENTS.md, skills and text added by plugins are kept.
- Before every call the conversation is written to `~/.pi/agent/freehand/sessions/<id>/transcript.json`. If the model changes the file, the change is saved as pi `context_edit` entries, so it survives resume and `/tree`. An edit the API rejects is undone. The file is deleted when pi exits; the session itself is untouched.
- A line with the turn, context size, tokens, cost and time follows each turn. It's hidden in the UI.
- Automatic compaction is off until the window overflows. `/compact` still works.

## Different from Freehand

- The model can drop, shorten and add items, but can't reorder them. New items go at the end.
- Reasoning stays in a message for as long as its tool calls do, because providers reject the calls without it.
- bash is pi's, so long output is cut the way pi cuts it.

## Providers that run their own tools

The Cursor provider never calls pi's tools, so Freehand stays idle on it. Add others to `skipProviders` in `~/.pi/agent/freehand/config.json`:

```json
{ "enabled": true, "skipProviders": ["cursor"] }
```

Plugins that watch for `edit` or `write` calls won't see changes made through bash.

## Tests

`npm test`. The end-to-end tests run the installed `pi` against a local fake model server.
