# pi-kit

Shared code for the `@saifymatteo` Pi extensions. It is a library, not a Pi package: Pi never loads it as an extension.

## Use

Add it to the package's `dependencies` and import a subpath lazily inside the command handler:

```ts
const { jsonFileScope, openSettingsDialog } = await import("@saifymatteo/pi-kit/settings-dialog");
```

| Subpath | Contents |
| --- | --- |
| `settings-dialog` | The `/<command> settings` dialog: a Global / Project scope picker, then an editor for simple fields (boolean, enum, number, short text); ctrl+s saves. |
| `dialog` | Overlay sizing shared by dialogs: `DIALOG_OVERLAY` for `ctx.ui.custom`, `dialogRows` for the rows that fit, `wheelAsArrows` to scroll with the mouse wheel. |
| `report-dialog` | `ReportDialog`: a scrollable Markdown report in a bordered overlay, with a title. |
| `usage-log` | For passive usage logs: local timestamps with offsets, agent metadata, TSV field and Markdown cell escaping. |
| `index-tools` | For tools that query a per-directory code index: `nestedIndexes` lists sub-project indexes a root index leaves out, `nestedIndexHint` words that for the model, `capOutput` limits result size. |

The kit imports only Node built-ins and the Pi host packages (`@earendil-works/pi-tui`, `@earendil-works/pi-coding-agent`) as peers. Pi loads each extension package with its own module root, so every package gets its own instance: keep the kit stateless.
