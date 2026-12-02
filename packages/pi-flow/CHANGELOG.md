# Changelog

## [Unreleased]

## [0.1.2] - 2026-12-02

### Changed

- The npm page's Homepage link opens this package's README instead of the monorepo root. The README shows the screenshot.

## [0.1.1] - 2026-12-02

### Changed

- First release through trusted publishing; no behaviour change.

## [0.1.0] - 2026-12-02

### Added

- `/flow grill|spec|tickets|implement|review|bug`: each phase opens a new session (except `spec` and `tickets`), sets its configured model and thinking level, and sends its skill prompt. Task, spec and ticket URLs carry over between phases; `/flow spec` and `/flow tickets` record the issues the agent created with `gh issue create` and queue `/flow implement`. A new-session phase with a missing, unknown or unauthenticated model stops instead of running on the current model. What you type after the phase name is sent as your own message; the phase's instructions follow as a separate `flow` message. Phases are configured in `<agent-dir>/extensions/flow.json`.
