# Changelog

Release notes are recorded from 0.1.3 onward.

## [Unreleased]

## [0.1.11] - 2026-12-23

### Changed

- `ask_user` and `wait_for_answers` results are top-level rows of the card, so answers stay visible when the card is folded. The `ask_user` row header shows the form title or the question count. The card summary counts them as "asked N question forms" and "collected N answer batches". Clicks on a top-level result go to the result first, so `ask_user` picture rows open on click. A background `ask_user` receipt holds no answers, so it stays folded.

## [0.1.10] - 2026-12-09

### Fixed

- A card's left and right borders stay continuous beside an image; rows that carry an image escape used to drop both edges.

## [0.1.9] - 2026-12-07

### Changed

- Skills, failures and presented images (pi-present) are top-level rows in call order, so you can see when each one happened. Adjacent skill loads share one Skills row.

## [0.1.8] - 2026-12-02

### Changed

- The npm page's Homepage link opens this package's README instead of the monorepo root.

## [0.1.7] - 2026-11-27

### Changed

- Builds and typechecks against Pi 1.6.1 host types (read-only `render()` lines and related type changes); no behaviour change.

## [0.1.6] - 2026-11-27

### Added

- With pi-cell-actions loaded, a grouped card's header copies every call in the card, and an expanded call copies itself or the whole group.

## [0.1.5]

### Fixed

- Keep new-request thinking and activity out of earlier tool cards, including steering messages received before session history is updated.

## [0.1.4]

### Added

- Include package release notes in Pi 1.5.0's Extension Updates.

## [0.1.3]

### Fixed

- Classify the package as an extension in the Pi package gallery.
- Show the package screenshot as its gallery preview.
