# Changelog

Release notes are recorded from 0.1.3 onward.

## [Unreleased]

## [0.1.10] - 2026-12-31

### Changed

- Force kill on Linux and macOS also ends children that detached with `setsid`. This includes shared daemons that the job started, such as a `tmux` server. Stop leaves them running and names them with their PIDs. macOS hides the data this needs for Apple's own programs, such as `/bin/sleep`, so those can still escape.
- Each background job on Linux and macOS has a `PI_BG_JOB` environment variable with a unique value.

## [0.1.9] - 2026-12-31

### Fixed

- Stop and Force kill on Linux and macOS now find children that started after launch and lost their parent. Before, a job could report "stopped" while such a child kept running. This includes servers left behind by a finished `server &` command. A child that detaches with `setsid` can still escape.

## [0.1.8] - 2026-12-24

### Changed

- The Background badge uses only pi-tui Text's `setText` on the call line. With pi-compact-tools, a collapsed row shows the badge from pi-compact-tools 0.1.12.

## [0.1.7] - 2026-12-02

### Changed

- The npm page's Homepage link opens this package's README instead of the monorepo root.

## [0.1.6] - 2026-11-27

### Changed

- Builds and typechecks against Pi 1.6.1 host types (read-only `render()` lines and related type changes); no behaviour change.

## [0.1.5]

### Fixed

- Raise the Windows process-command timeout from 15s to 60s: machines where the `Win32_Process` WMI enumeration takes 20s+ failed background-job identity scans and stop/kill bookkeeping.

## [0.1.4]

### Added

- Include package release notes in Pi 1.5.0's Extension Updates.
- Add an interactive `/bg` list, bounded live output, and a running-job footer count.
- Provide separate confirmed graceful-stop and force-kill actions, with no automatic escalation.

### Fixed

- Verify process creation identities and tracked descendant exit, retaining known survivors for retry even after a launcher exits.
- Isolate Windows job consoles so graceful Ctrl+C can run Bash and PowerShell cleanup handlers without interrupting Pi.

## [0.1.3]

### Fixed

- Classify the package as an extension in the Pi package gallery.
- Show the package screenshot as its gallery preview.
