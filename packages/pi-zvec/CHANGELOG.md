# Changelog

Release notes are recorded from 0.1.3 onward.

## [Unreleased]

## [0.3.3] - 2026-12-09

### Fixed

- `zvec_search` exact mode no longer ignores `limit`: it caps matches per file (default 5). One unbounded call had returned about 2 MB.
- Results are capped at 24,000 characters, and each line at 400, so minified files cannot flood the context.

### Changed

- When the root index leaves out separately indexed sub-projects, the result names them and says to pass `path`.
- The tool guidance now says to search by meaning before grep or reading files.

## [0.3.2] - 2026-12-03

### Changed

- The settings dialog now comes from the shared `@saifymatteo/pi-kit` dependency instead of a copied file. No visible change.

## [0.3.1] - 2026-12-02

### Changed

- The npm page's Homepage link opens this package's README instead of the monorepo root.

## [0.3.0] - 2026-11-25

### Changed

- **Breaking:** `/zvec-init`, `/zvec-sync` and `/zvec-status` are now `/zvec init|sync|status`. The old names are gone.

### Added

- `/zvec settings`: Global / Project dialog for `autoInit`, `syncOnSettle` and `embedding`.

## [0.2.0] - 2026-11-25

### Added

- JSON schema for `zvec.json` (`schemas/zvec.schema.json`); the auto-created global config and the example include its `$schema` line, which the loader ignores.

### Changed

- Project overrides move to `<project-root>/.pi/extensions/zvec.json`. The older `.pi/zvec.json` is still read when the new file is absent and is never moved.

## [0.1.7]

### Fixed

- Treat zg's successful "No indexable files were found" output as an empty-workspace no-op instead of a missing-index failure.

## [0.1.6]

### Fixed

- Use zg 0.3's flag-based management commands and explicit search routes instead of legacy subcommands.
- Resolve the native zg executable on Windows so regex arguments bypass the npm command shim.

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
