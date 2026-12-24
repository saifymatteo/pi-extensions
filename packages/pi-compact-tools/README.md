# Compact tool cards

![Four tool calls folded into one card, then expanded with Ctrl+O](screenshot.png)

*Four tool calls in a row fold into one summary card. Ctrl+O expands it, and each call keeps its own status and output.*

Groups consecutive tool calls into compact expandable transcript cards.

## Try locally

From the repository root:

```sh
pi -e ./packages/pi-compact-tools
```

This uses your normal personal resources unless you isolate the agent home. Follow the [root README](../../README.md#isolated-sessions) to avoid loading an existing copy of the extension. Nothing is installed globally. 

## Configuration and requirements

Ctrl+O toggles expansion; child rows retain individual disclosure controls. Changes rendering, not tool execution.

`<agent-dir>/extensions/compact-tools.json` sets how the card shows each tool, by tool name. Built-in entries cover only the host's tools (read, bash, edit, ...). Every other package's tool is yours to configure here; packages such as [pi-agent-ask](../pi-agent-ask/README.md#compact-tools-rows) and [pi-present](../pi-present/README.md#compact-tools-row) carry a snippet in their README. The file is created on first load with an empty `tools` map. An entry for a built-in tool merges over it, so list only the fields you change. Run `/reload` after an edit. The [schema](schemas/compact-tools.schema.json) describes every field.

This entry makes pi-blackhole's `recall` a closed row that stays visible when the card is folded. An error text keeps it a normal folded child:

```json
{
  "$schema": "https://raw.githubusercontent.com/saifymatteo/pi-extensions/main/packages/pi-compact-tools/schemas/compact-tools.schema.json",
  "tools": {
    "recall": {
      "label": ["recalled", "lookup", "lookups"],
      "subject": ["{refs} {query}", "history"],
      "topLevel": true,
      "open": false,
      "foldWhen": { "text": "^(No session file|source accepts only)" }
    }
  }
}
```

- `label`: `[verb, singular, plural]` in the folded summary ("Recalled 2 lookups").
- `subject`: templates for the text after the tool name. `{key}` is an argument, `{#key:one:many}` an array's length with its noun. The first template with a value wins.
- `topLevel`, `open`: show a successful result as a card row, open or closed at first.
- `foldWhen`: `"text"` or `"details.<path>"` with a regex; a match keeps the result folded.
- `summary`: `"images"` counts the row as "showed N images".

## Compatibility and safety

Uses public tool-renderer registration plus private assistant/tool component prototype and layout patches. Test visually on your exact Pi release. Do not stack competing transcript-renderer patches without testing.

Imported host APIs are declared as peer dependencies and supplied by the Pi host. A `*` peer range describes host resolution, not a guarantee of compatibility with every release. See root verification notes for what was actually exercised.

## Status

Part of the [pi-extensions](../../README.md) collection. No personal settings or credentials are included; see [NOTICE.md](NOTICE.md) for licensing and provenance.
