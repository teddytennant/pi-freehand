# pi-freehand

Makes [pi](https://pi.dev) work the way [Microsoft Freehand](https://github.com/microsoft/FreeHand) does: a short prompt, one `bash` tool, and a transcript the model edits itself. pi's UI, sessions, slash commands, skills and plugins stay.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/teddytennant/pi-freehand/main/install.sh | sh
```

This installs pi first if you don't have it. If you do, `pi install https://github.com/teddytennant/pi-freehand` is enough. Tested with pi 1.7 and 1.12.

It's on once installed. `/freehand off` brings back pi's prompt and file tools, `/freehand on` returns, and `/freehand status` prints the transcript path.

## Why

Harnesses tell the model how to work: which tool reads a file, when to compact, what to keep. Freehand's authors tested whether frontier models still need that. Averaged over five benchmarks with GPT-6-astra and Claude Opus 5.5:

| | Score | Cost per task | Time per task |
|---|---|---|---|
| Freehand | 63.2% | $3.41 | 31.7 min |
| pi | 59.3% | $4.59 | 36.5 min |

Those are the [paper's](https://arxiv.org/abs/2612.02442) numbers for Microsoft's Freehand and pi 0.87.1. This extension hasn't been benchmarked.

Use a frontier model. On smaller ones the result flips: with GPT-6 Sol, Codex beat Freehand 34.9% to 29.2% on Terminal-Bench 4.

## What changes

- pi's read, edit, write, grep, find and ls tools go away. Plugin and MCP tools stay.
- Freehand's prompt replaces pi's. AGENTS.md, skills and text added by plugins are kept.
- The conversation is written to `~/.pi/agent/freehand/sessions/<id>/transcript.json` before every call, and the model can cut or shorten it. Edits are saved in the pi session, so they survive resume and `/tree`. An edit the API rejects is undone. The file is deleted when pi exits.
- After each turn that runs a tool, the model sees its context size, tokens, cost and time. This is hidden in the UI.
- pi doesn't compact until the window overflows. `/compact` still works.

## Limits

- The model can drop, shorten and add items, but not reorder them. New items go at the end.
- Reasoning stays in a message for as long as its tool calls do, because providers reject the calls without it.
- Plugins that watch for `edit` or `write` calls won't see changes made through bash.
- The Cursor provider runs its own tools, so Freehand stays idle on it. Add others to `skipProviders` in `~/.pi/agent/freehand/config.json`:

```json
{ "enabled": true, "skipProviders": ["cursor"] }
```

## Tests

`npm test`. The end-to-end tests run the installed `pi` against a local fake model server.

## License

MIT. The prompt is adapted from Microsoft Freehand, see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
