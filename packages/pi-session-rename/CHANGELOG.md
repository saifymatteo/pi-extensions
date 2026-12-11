# Changelog

Release notes are recorded from 0.1.3 onward.

## [Unreleased]

## [0.5.0] - 2026-12-11

### Added

- The `session-rename` entry of a generated title records `model`, the configured `provider/id` that answered. For a `baseUrl` entry it also records `served`, the model the router actually used, when that differs from `id`.

## [0.4.0] - 2026-12-03

### Added

- `/session-rename now` titles the session from the latest prompt, replacing a manual name.
- `/session-rename settings` edits `trigger` and `timeoutSeconds`; it is also listed in `/pi-extensions`.
- `trigger`: `first` (default) titles once from the first prompt; `latest` checks every prompt and retitles on a new topic.
- `timeoutSeconds` (default 60) sets the time limit for each model. A model that times out now falls through to the next one; before, one 60-second deadline covered all models, so a hung first model skipped every fallback.

### Changed

- The settings dialog now comes from the shared `@saifymatteo/pi-kit` dependency instead of a copied file. No visible change.
- When every model fails, the first prompt becomes the title. Before, the next prompt retried, so the title could come from a later prompt.

## [0.3.1] - 2026-12-02

### Changed

- The npm page's Homepage link opens this package's README instead of the monorepo root.

## [0.3.0] - 2026-11-25

### Added

- A missing `extensions/session-rename.json` is created once with only `$schema` for editor completion; titles still need a `model`. An existing file is never overwritten.

## [0.2.0] - 2026-11-25

### Added

- JSON schema for `session-rename.json` (`schemas/session-rename.schema.json`) for editor completion and validation. A top-level `$schema` line is ignored at runtime.

## [0.1.7]

### Fixed

- Titles no longer fail with `length` on reasoning models: with thinking on, the output budget is 4,096 tokens (was 1,024), since a long prompt can make the model reason past 1,024 before answering.
- `fallbackModels` now cover failed replies too: an error, a reply cut off by the token limit, or one that is not title JSON tries the next entry, and the warning appears only when every entry fails. Previously fallbacks applied only when an earlier model had no credentials.

## [0.1.6]

### Fixed

- Herdr tab mirroring no longer blocks Pi: `herdr tab get`/`rename` run asynchronously in the background, one at a time and in order, instead of synchronously on session start and on every rename (up to 2 seconds each when herdr hung). Shutdown still waits for the original tab label to be restored.

## [0.1.5]

### Added

- Model entries are objects, matching pi-blackhole: `model` and `fallbackModels` take `{"provider", "id", "thinking"?, "baseUrl"?}`, so each model sets its own reasoning level. `"provider/model-id"` strings, `fallbacks`, and a top-level `thinking` still load.
- An entry with `baseUrl` is called directly over the OpenAI Chat Completions API with its provider's `auth.json` key, so titles work without the extension that registers the provider (e.g. pi-9router) being loaded.

## [0.1.4]

### Added

- Include package release notes in Pi 1.5.0's Extension Updates.

## [0.1.3]

### Fixed

- Classify the package as an extension in the Pi package gallery.
- Show the package screenshot as its gallery preview.
