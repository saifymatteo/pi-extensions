# pi-stamp

![Transcript with right-aligned timestamps](screenshot.png)

*Two dim rows per prompt: when you sent it, and when the answer finished with the total time.*

Add two quiet, right-aligned rows per prompt in Pi's TUI transcript: the time you sent the prompt, and the time the final reply finished plus the total time, tool calls included.

```text
Your message
                                    14:32:08

Assistant reply
                            14:32:20 · 12.4s
```

The prompt row appears when the reply starts, below any attachments or previews. There are no rows per message: Pi puts a blank line before every extension row, so per-message rows made tool-heavy replies twice as long.

A stamp from an earlier day shows its date too: `2026-12-08 14:32:08`.

## Running locally

From the monorepo root:

```sh
pi -e ./packages/pi-stamp
```

**Warning:** this extension uses your existing Pi resources and settings unless you load it in an isolated home (see the root README). Do not load two copies of the same extension (for example narumiruna's `@narumitw/pi-stamp` alongside this package): stamps duplicate.

## Commands and shortcuts

- `/stamp settings` — edit the clock format and the reply time. Changes apply at once, also to old stamps.

## Settings and storage

Global file: `<agent-dir>/extensions/stamp.json`, created with the defaults on first load.

| Key | Default | Meaning |
| --- | --- | --- |
| `clock` | `"24h"` | `24h` shows `14:32:08`; `12h` shows `2:32:08 PM`. |
| `showDuration` | `true` | Show the total time from the prompt to the final reply on the finish row. |

Each stamp is a custom session entry holding only a time in epoch milliseconds (and the total time on the finish row). Pi saves it with the session but never sends it to the model.

## Privacy and operations

No network requests, timers or model tools. Stamps are added only in TUI mode.

## Compatibility

Node.js >=24 for development checks. Requires Pi's `registerEntryRenderer` API. Host imports are wildcard peers.

See [NOTICE.md](NOTICE.md) for provenance.
