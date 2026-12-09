# Changelog

## [Unreleased]

## [0.1.2] - 2026-12-09

### Fixed

- A tall image no longer goes blank when you scroll into it: it is drawn as strips of 4 rows, so each part keeps its own anchor line. PNG, JPEG, GIF and WebP are cut by photon after the first draw, without blocking the UI.

## [0.1.1] - 2026-12-07

### Changed

- First release through trusted publishing.

## [0.1.0] - 2026-12-07

### Added

- `present` tool: shows a local image inline in the transcript; the image stays out of the agent context.
