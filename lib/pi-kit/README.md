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

The kit imports only Node built-ins and the Pi host packages (`@earendil-works/pi-tui`, `@earendil-works/pi-coding-agent`) as peers. Pi loads each extension package with its own module root, so every package gets its own instance: keep the kit stateless.
