# Changelog

## [Unreleased]

## [0.3.0] - 2026-12-16

### Changed

- A new-session phase without a `model` runs on the current model and thinking level instead of stopping. A phase you have pinned to a model is unchanged. The README shows a `handoff` phase that uses this.

### Added

- `{transcript}` in a phase prompt: the path of a temp file with the current session as plain text, without thinking and with long tool results cut. A handoff phase reads it instead of the much larger session file.
- The README names the skills the built-in phases call (Matt Pocock's skills), what each phase intends, what they need, and how to use other skills.

## [0.2.0] - 2026-12-07

### Changed

- `/flow grill` tells the agent that the phase ends at a confirmed plan, so it waits for the next phase before it builds.

### Removed

- `/flow tickets`, and the `capture` and `next` phase settings: `/flow` no longer records issues from `gh issue create` output. Pass the spec URL to `/flow implement`. To have one phase write spec and tickets, add that instruction to the `spec` prompt in `flow.json` (example in the README). A `flow.json` that still has these keys loads; the keys are ignored. A `tickets` or `spec` phase in your own `flow.json` stays as you wrote it.

## [0.1.2] - 2026-12-02

### Changed

- The npm page's Homepage link opens this package's README instead of the monorepo root. The README shows the screenshot.

## [0.1.1] - 2026-12-02

### Changed

- First release through trusted publishing; no behaviour change.

## [0.1.0] - 2026-12-02

### Added

- `/flow grill|spec|tickets|implement|review|bug`: each phase opens a new session (except `spec` and `tickets`), sets its configured model and thinking level, and sends its skill prompt. Task, spec and ticket URLs carry over between phases; `/flow spec` and `/flow tickets` record the issues the agent created with `gh issue create` and queue `/flow implement`. A new-session phase with a missing, unknown or unauthenticated model stops instead of running on the current model. What you type after the phase name is sent as your own message; the phase's instructions follow as a separate `flow` message. Phases are configured in `<agent-dir>/extensions/flow.json`.
