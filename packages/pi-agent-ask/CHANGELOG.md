# Changelog

## [Unreleased]

## [2.1.2] - 2026-12-25

### Fixed

- `type: "preview"` panes keep preview text as written: runs of spaces and the first line's indent survive, so ASCII diagrams stay aligned. Lines wider than the pane break at the pane edge instead of at word boundaries.

## [2.1.1] - 2026-12-24

### Changed

- Answer cards show a chosen option once, on its `●` row. The `❯` row appears only for a typed custom answer or an unanswered question, and a note on the one chosen option reads `Note:` without repeating its label.

## [2.1.0] - 2026-12-23

### Changed

- Answer cards (async messages, `ask_user` results and `wait_for_answers` results) list each question as a numbered block: the prompt, its options with the chosen ones marked `●`, then `❯ <answer>` and any notes.
- `wait_for_answers` shows the answer card instead of the raw model text.
- The async answer card uses the same header as other background results (`✓ Answers received · <title>`) on the custom-message background, without the accent borders.
- Pasted pictures show under the question they belong to, as folded `Image #n` rows; click a row to view the picture. Answer and note markers on the cards use the same numbers (`[Image #2]`) instead of a count. Text sent to the model is unchanged.
- Async answers record their option labels (`options` in the answer details). Answers saved before this change render without the option list.

## [2.0.2] - 2026-12-02

### Changed

- The npm page's Homepage link opens this package's README instead of the monorepo root.

## [2.0.1] - 2026-11-27

### Changed

- Builds and typechecks against Pi 1.6.1 host types (read-only `render()` lines and related type changes); no behaviour change.

## [2.0.0] - 2026-11-25

### Changed

- **Breaking:** `/ask-settings` is now `/ask settings`. The old name is gone.

## [1.3.0] - 2026-11-25

### Added

- JSON schema for `pi-agent-ask.json` (`schemas/pi-agent-ask.schema.json`) for editor completion and validation. Saved configs start with its `$schema` URL; an existing `$schema` is kept, and the loader ignores the key.

## [1.2.2] - 2026-11-24

### Changed

- Moved into the [pi-extensions](https://github.com/saifymatteo/pi-extensions) monorepo (`packages/pi-agent-ask`); the npm package name is unchanged. Issues and releases now live there.
- Changes from this release onward are AGPL-3.0-only. The upstream MIT notice is kept in `LICENSE.MIT` and still covers the upstream code; versions 1.2.1 and earlier remain MIT.
- Now also bundled in the all-in-one `@saifymatteo/pi-extensions` collection. Install either the collection or this package, not both.
- Requires Node.js 24 or newer.

## [1.2.1]

- Report foreground and background question forms as blocked in Herdr GUI through native Pi program status, including background remounts.
- Preserve the existing blocked lifecycle events for Herdr TUI compatibility.

## [1.2.0]

- Keep long inline and file-backed proposals readable in a bounded, styled preview pane, with the options and footer outside the paged content.
- Add PageUp/PageDown and Home/End navigation, a visible row range, and layout recalculation on terminal resize.
- Support hover-targeted mouse-wheel scrolling in fullscreen mode: scroll the preview or transcript independently without changing keyboard focus or spilling past preview boundaries.
- Preserve native answer/note editor shortcuts and support the same preview navigation in foreground, background, and recovered forms.

## [1.1.2]

- Rewrite the README to credit the upstream projects and their original READMEs, listing only this fork's changes.

## [1.1.1]

- Reduce agent context with shorter tool descriptions and field-local guidance while preserving the API and interactive features.
- Guide agents to use preview files for long content already on disk instead of copying it into tool calls.
- Add regression checks for guidance and schema sizes.

## [1.1.0]

- Reuse compatible clipboard extensions inside Ask answers and notes through optional provider events, with built-in clipboard reading as fallback when no provider is loaded.
- Keep Alt+V and Ctrl+Alt+V available inside Ask when Pi's image-paste binding is disabled, without changing normal chat shortcuts.
- Validate provider images and clean up pending reads so late replies cannot attach to a closed editor.

## [1.0.1]

- Align image integration coverage with the trimmed fork's two-tool surface.
- Publish the post-rebase standalone fork with npm provenance.

Notable changes to `@saifymatteo/pi-agent-ask` are recorded here.

This project is a trimmed fork of [alexshpunt/pi-agent-ask](https://github.com/alexshpunt/pi-agent-ask); see that repository for the history of the upstream project.
