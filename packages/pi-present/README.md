# pi-present

![An agent presents a screenshot inline in the transcript](screenshot.png)

*Two presented images inside a pi-compact-tools card, in call order with skills and a failure. You see the images; the agent receives one line per image.*

Registers one tool, `present`. It shows a local image (PNG, JPEG, GIF, WebP) inline in the transcript.

The model receives only `Shown to the user: <path>`. The result stores only the path in its UI-only details, and the row reads the file when it draws, so the session file stays small. If the file changes later, the row shows the new image; if the file is gone, the row shows a link and the reason.

With pi-compact-tools and the snippet below, the image is a top-level row of the tool card (`▾ present: <path>`), visible when the card is folded; a click on the header folds the image.

Inspired by [zaypen/pi-present](https://github.com/zaypen/pi-present). This version shows local images only: the agent can write text into its reply itself.

## Try locally

From the repository root:

```sh
pi -e ./packages/pi-present
```

## Configuration and requirements

No config files. Images need a terminal with a graphics protocol (Kitty, Ghostty, WezTerm, iTerm2). Pi's `terminal.showImages` and `terminal.imageWidthCells` settings apply. Outside the TUI the tool returns the path.

### compact-tools row

If you use pi-compact-tools, add this entry to `tools` in `<agent-dir>/extensions/compact-tools.json`, then run `/reload`:

```json
"present": { "topLevel": true, "subject": ["{path}"], "summary": "images" }
```

## Status

Part of the [pi-extensions](../../README.md) collection. See [NOTICE.md](NOTICE.md) for licensing.
