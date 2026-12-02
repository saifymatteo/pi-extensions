# Changelog

Release notes are recorded from 0.1.3 onward.

## [Unreleased]

## [0.1.9] - 2026-12-02

### Changed

- The npm page's Homepage link opens this package's README instead of the monorepo root.

## [0.1.8] - 2026-12-02

### Added

- Slash commands that send their own prompt can claim the queued images over the `pi-clipboard-image:claim` event, so an image pasted after `/flow bug` reaches the model. Claimed image files are kept until the OS clears its temp directory.

## [0.1.7] - 2026-11-27

### Changed

- Builds and typechecks against Pi 1.6.1 host types (read-only `render()` lines and related type changes); no behaviour change.

## [0.1.6] - 2026-11-25

### Fixed

- Image paths and resize notes go in a separate custom message after the prompt, so the user message shows only what was typed. Each note is labelled with its marker (`[Image #2: original 2704x694, displayed at 2000x513. …]`) instead of core's unlabelled `[Image: …]`. Steer and follow-up messages sent while the agent is running keep them inline.

## [0.1.5]

### Fixed

- Label appended image paths with their `[Image #N]` marker number, so removing an earlier image no longer points a later marker at the wrong path.

## [0.1.4]

### Added

- Include package release notes in Pi 1.5.0's Extension Updates.

## [0.1.3]

### Fixed

- Classify the package as an extension in the Pi package gallery.
- Show the package screenshot as its gallery preview.
