# Changelog

Release notes are recorded from 0.1.3 onward.

## [Unreleased]

## [0.3.2] - 2026-12-03

### Changed

- The settings dialog now comes from the shared `@saifymatteo/pi-kit` dependency instead of a copied file. No visible change.

## [0.3.1] - 2026-12-02

### Changed

- The npm page's Homepage link opens this package's README instead of the monorepo root.

## [0.3.0] - 2026-11-25

### Added

- `/vision settings`: dialog for `imagePolicy` and `lang`.
- A missing `extensions/vision-toolkit.json` is created once with only `$schema` for editor completion; image handling still needs a `model`. An existing file is never overwritten.

## [0.2.0] - 2026-11-25

### Added

- JSON schema for `vision-toolkit.json` (`schemas/vision-toolkit.schema.json`) for editor completion and validation. A top-level `$schema` line is ignored at runtime. The example config includes it.

## [0.1.6]

### Changed

- Model entries in `vision-toolkit.json` are objects, matching pi-blackhole: `model` and `fallbackModels` take `{"provider", "id", "baseUrl"?, "apiKey"?, "protocol"?, "thinking"?}`. `thinking` is sent as `reasoning_effort` (capped at `high`) by the extension and the skill CLIs. `"provider/model-id"` strings, `fallbacks`, and the `providers` map still load.
- Stop reading other extensions' config files (previously `saifymatteo/9router.json`). Runtime-registered providers such as 9router resolve from the entry's `baseUrl` plus the `auth.json` credential, so pi-vision works without any other package installed.

### Fixed

- The skill CLIs no longer carry a previous candidate's `protocol` into a fallback candidate.
- `vision-doctor` masks `apiKey` values set on model entries.

## [0.1.5]

### Fixed

- Send `stream: false` on describe requests: gateways that stream by default returned `text/event-stream`, which broke `response.json()` with `JSON Parse error: Unexpected identifier "data"` and blocked every image.

## [0.1.4]

### Added

- Include package release notes in Pi 1.5.0's Extension Updates.

## [0.1.3]

### Fixed

- Classify the package as both an extension and a skill package in the Pi package gallery.
- Show the package screenshot as its gallery preview.
