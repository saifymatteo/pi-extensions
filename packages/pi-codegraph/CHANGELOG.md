# Changelog

Release notes are recorded from 0.1.3 onward.

## [Unreleased]

## [0.3.3] - 2026-12-09

### Changed

- `codegraph_explore` defaults to `--max-files 3` (about 11k characters instead of 25k) and caps results at 24,000 characters.
- When the root index leaves out separately indexed sub-projects, the result names them and says to pass `path`.
- The tool guidance now says to explore before grep or reading files.

## [0.3.2] - 2026-12-03

### Changed

- The settings dialog now comes from the shared `@saifymatteo/pi-kit` dependency instead of a copied file. No visible change.

## [0.3.1] - 2026-12-02

### Changed

- The npm page's Homepage link opens this package's README instead of the monorepo root.

## [0.3.0] - 2026-11-25

### Changed

- **Breaking:** `/codegraph-init`, `/codegraph-sync`, `/codegraph-status` and `/codegraph-unlock` are now `/codegraph init|sync|status|unlock`. The old names are gone.

### Added

- `/codegraph settings`: Global / Project dialog for `autoInit` and `syncOnSettle`.

## [0.2.0] - 2026-11-25

### Added

- JSON schema for `codegraph.json` (`schemas/codegraph.schema.json`); the auto-created global config and the example include its `$schema` line, which the loader ignores.

### Changed

- Project overrides move to `<project-root>/.pi/extensions/codegraph.json`. The older `.pi/codegraph.json` is still read when the new file is absent and is never moved.

## [0.1.5]

### Added

- Include package release notes in Pi 1.5.0's Extension Updates.

## [0.1.4]

### Fixed

- Defer CLI checks, configuration, and index initialization until after session startup to avoid blocking Pi.
- Cancel stale initialization when the active session changes.

## [0.1.3]

### Fixed

- Classify the package as an extension in the Pi package gallery.
- Show the package screenshot as its gallery preview.
