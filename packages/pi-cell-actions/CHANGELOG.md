# Changelog

## [Unreleased]

## [0.1.5] - 2026-12-24

### Changed

- On a multi-call card, the header's buttons read **all output** / **all input**; an expanded call's menu copies only that call, without the repeated group copies.
- Multi-call cards join in through the versioned `pi-cell-actions:tool-group` and `pi-cell-actions:tool-hover` events instead of `globalThis` slots; see Integration events in the README. Group copy on pi-compact-tools cards needs pi-compact-tools 0.1.12.

## [0.1.4] - 2026-12-02

### Changed

- The npm page's Homepage link opens this package's README instead of the monorepo root.

## [0.1.3] - 2026-11-30

### Fixed

- A code block whose first or last line wraps in the transcript gets its copy and run menu again; long one-line commands at some terminal widths fell back to the surrounding paragraph's text copy.

## [0.1.2] - 2026-11-27

### Changed

- Builds and typechecks against Pi 1.6.1 host types (read-only `render()` lines and related type changes); no behaviour change.

## [0.1.1] - 2026-11-27

### Changed

- First release published from GitHub Actions through npm trusted publishing; no code changes.

## [0.1.0] - 2026-11-27

### Added

- Hover a paragraph, list, heading, code block or table of a message, or a tool call, in the fullscreen transcript for a yellow `⋯` badge; hover the badge for copy actions. Tables copy as Markdown, TSV or CSV; tool cards copy their input or output, per call or for a whole pi-compact-tools group. The Esc key closes an open menu.
- `bash`, `sh`, `shell` and `zsh` code blocks get a **run** action: after a confirmation, the output appears below as a message the model sees on its next turn.
