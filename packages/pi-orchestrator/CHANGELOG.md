# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `/orchestrator stop <run>` stops one subagent, and `/orchestrator stop all` stops all. The orchestrator gets a cancelled Result for each.

### Changed

- Escape no longer stops async subagents: they go on and report. It still stops a blocking call or a chain. Use `/orchestrator stop all` to stop the rest.
- A subagent that goes on past its turn budget has its tools blocked after 5 turns, so that it can still write its report. The hard kill now comes after 10 turns instead of 5.

### Fixed

- Several finished subagents no longer lose Results when Escape is pressed while they wait for delivery.
- A Result that arrives during `/compact` is delivered after it, not only after your next message.
- A resumed subagent learns that it has a new turn budget. Before, it could still follow the earlier message to stop.

## [0.17.0] - 2026-12-21

### Added

- Budget checkpoint (experimental): at 80% of an async Worker's turn budget, the orchestrator gets a notice with the Worker's recent tool calls and text. It can call `{action: "extend", runId, turns}` to raise the budget, up to 3× the base. Without an answer the Worker wraps up at the budget as before. Turn it off with `budgetCheckpoint: false`.

## [0.16.3] - 2026-12-11

### Fixed

- A subagent that crashes now shows the end of its error output in its Result, not only "pi child closed before agent_settled".

## [0.16.2] - 2026-12-03

### Changed

- The settings dialog now comes from the shared `@saifymatteo/pi-kit` dependency instead of a copied file. No visible change.

## [0.16.1] - 2026-12-02

### Changed

- The npm page's Homepage link opens this package's README instead of the monorepo root.

## [0.16.0] - 2026-12-02

### Added

- Report verdict: every Worker opens its final report with `done`, `question` or `blocked`. The word appears in the delivered Result header, the fleet widget and the Atelier panel, and the orchestrator's guidelines say how to act on each.
- `resume: <Subagent session path>` continues a finished Worker's session with the orchestrator's reply as `task`, keeping its context; use it to answer a `question` or unblock a `blocked` Worker.

### Removed

- The `status` and `steer` actions. The async orchestrator is idle while Workers run, so it had no moment to use them; it now answers a finished Worker with `resume` instead.

## [0.15.1] - 2026-11-27

### Changed

- Builds and typechecks against Pi 1.6.1 host types (read-only `render()` lines and related type changes); no behaviour change.

## [0.15.0] - 2026-11-27

### Added

- `{action: "steer", runId, message}` redirects a running Worker (too long, out of scope, wrong approach) without cancelling it. The Worker reads the message after its current turn and keeps its context. Queued and finished runs refuse.
- `{action: "status"}` shows each running Worker's turn count and latest tool call, so the orchestrator can supervise on demand without reading the Worker's transcript.

### Fixed

- Cancelled and failed async Results no longer repeat "Cancelled by orchestrator." and the `Subagent session:` line.

## [0.14.0] - 2026-11-25

### Changed

- **Breaking:** `/orchestrator-tools` is now `/orchestrator tools`. The old name is gone.

### Added

- `/orchestrator settings`: dialog for every on/off and numeric setting in the selected config file.
- A missing `extensions/orchestrator.jsonc` is created once with `$schema` and every default. An existing file is never overwritten; project files are never created.

## [0.13.0] - 2026-11-25

### Changed

- The user config now lives in `~/.pi/agent/extensions/orchestrator.jsonc`. An existing `~/.pi/agent/orchestrator.jsonc` (or legacy `.json`) moves there once on load, symlink-safe; if the move fails, the old file is read for that session. Fresh installs save into `extensions/`.
- The editor JSON Schema is now hand-written and carries an `$id` pointing at its unversioned GitHub raw URL (`https://raw.githubusercontent.com/saifymatteo/pi-extensions/main/packages/pi-orchestrator/schemas/orchestrator.schema.json`); saving replaces a version-pinned jsdelivr `$schema` written by earlier releases with it. The `schema:generate` script is gone; a test keeps schema defaults in step with the runtime defaults.

## [0.12.0] - 2026-11-24

### Changed

- Moved into the [pi-extensions](https://github.com/saifymatteo/pi-extensions) monorepo (`packages/pi-orchestrator`); the npm package name is unchanged. Issues and releases now live there.
- Relicensed from MIT to AGPL-3.0-only. Versions 0.11.0 and earlier remain MIT.
- Now also bundled in the all-in-one `@saifymatteo/pi-extensions` collection. Install either the collection or this package, not both.
- Requires Node.js 24 or newer (was 22.6).

## [0.11.0] - 2026-10-26

### Added

- Configuration lookup in session-local `.pi/extensions/`, then the agent directory's `extensions/`, then the original agent directory, respecting `PI_CODING_AGENT_DIR`. The first directory with a config wins (`.jsonc` before `.json`, no merging); saves and legacy migration stay there, leaving lower-priority files untouched. With no existing config, saves retain the original agent-directory default. Reload the extension or start a new session after moving a config.

## [0.10.0] - 2026-10-24

### Added

- Optional pi-atelier **Orchestrator Fleet** panel (`orchestrator:fleet`) through the public `pi-atelier:sidebar-panels` protocol v1, showing the existing fleet state in compact left-aligned structured text rows (no `keyValues`), with idle AUTO/ENGAGED mode and a bullet roster, plus a two-line active header, without task/prompt excerpts or a dependency. New panels start hidden; enable it via `/atelier` → Settings → Display or `/atelier display`. No native Subagents cost graph integration.
- `showFleetWidget` (default `true`) controls only the live transcript-area fleet widget. Set it to `false` for manual sidebar handoff; Result messages, acceptance messages, and transcripts are unaffected. Consumer discovery never hides the widget automatically: the sidebar protocol has no visibility acknowledgement.

## [0.9.0] - 2026-10-22

### Added

- Session-scoped agent producer exposed through the `async-work:providers:v1` event-bus protocol: atomic result leases let other extensions collect outcomes without another run registry. Timeout/independent cancellation releases ownership; parent Escape and teardown still cancel the fleet (ADR-0021).

### Changed

- Reorganize documentation into a quickstart README and focused configuration, usage, custom-agent, and development guides.
- Async agent outcomes remain held while the parent is busy or an extension consumer owns them. Completed pre-settle boundaries append result drafts without replacing existing work; positive branch receipts or committed handoff consume outcomes, with a one-shot true-idle fallback for late completions and missing boundary drafts.

## [0.8.0] - 2026-10-19

### Added

- Shared per-session Worker capacity: `maxConcurrency` (default `4`), `maxQueuedRuns` (default `32`, `0` disables queueing), and explicit `retry-delivery` for retained async outcomes without rerunning Workers (ADR-0020).
- `keepToolOverrides` (default `{}`): case-insensitive exact tool-name exceptions with `allowed` / `blocked` values, applied after the unchanged `keepTools` baseline for the engaged parent only. `delegate` remains always allowed; AUTO mode and Workers are unchanged.

### Changed

- All dispatch modes share one live-session lifecycle owner and FIFO queue, with atomic parallel-batch admission; the widget and status expose queued work and pending or failed delivery. Async insertion requires matching current-parent transcript confirmation, with no automatic blind retries.

### Fixed

- Parent prompt forwarding captures current pre-policy guidelines in AUTO as well as engaged mode, avoiding missing guidelines in fresh AUTO sessions and stale guidelines after disengaging. AUTO tool access and policy behavior remain unchanged.
- Accepted runs retain their original id through unexpected runner failure and per-run cancellation, including queued work. Slots remain occupied through cleanup; ESC and teardown stop all accepted work and suppress result pushes.
- `/orchestrator-tools` now saves binary per-tool choices as overrides instead of rewriting `keepTools`, preserving automatic discovery and group rules for siblings and future tools. Choosing the baseline result removes that tool's override. Successful manual edits refresh the advertised policy; failed saves restore the previous choice without applying new permissions.
- Successful configuration writes are no longer reported as failed when subsequent legacy-file cleanup fails; cleanup emits a warning instead.

## [0.7.0] - 2026-10-18

### Added

- Shared-source configuration JSON Schema for editor completion, hover documentation, and strict unknown-key diagnostics, with a committed `schemas/orchestrator.schema.json` artifact and version-pinned public references. Normal saves add or refresh extension-owned `$schema` references while preserving custom URLs and comments; loading never writes or fetches schemas, and runtime acceptance remains unchanged. README documents setup, development references pending the first schema-bearing release, and maintainer regeneration via `npm run schema:generate` (ADR-0019)

## [0.6.0] - 2026-10-09

### Added

- Mode-invariant delegate usage guidance (when to reach for the tool, mode selection, self-contained task prompts, result reporting, one-level-deep) is now contributed as the `delegate` tool's `promptGuidelines`, so it lands in the system-prompt rules section in **both** AUTO and engaged mode — AUTO sessions no longer rely on the tool description alone to reach for the tool. The guidelines carry no config-derived text (the dispatch default stays in the tool description and schema), so the rules section is stable across config changes; the delegation policy keeps only engaged-only content, removing the previous duplication (ADR-0018)

## [0.5.0] - 2026-10-06

### Changed

- README: new "Match custom and local extensions" section explains how `ext:<id>` is derived from a tool's `sourceInfo` path (package name under `node_modules`, otherwise the entry file's name), why settings.json `extensions` entries like hindsight's `dist/pi.js` must be matched by tool-name glob (`hindsight_*`, not `ext:hindsight`), and a goal-by-goal table for keeping/blocking a tool on the parent vs. children
- Engaged-mode policy text audited and de-duplicated: async-delivery semantics stated once (intro rule) instead of three times, allow-list folded into the intro sentence, single-agent flow line trimmed to the live half, vague rule-3 clause dropped; ~1 in 7 tokens off every engaged turn
- Trim the delegate tool description and async acceptance text (model-facing context): modes/actions/escape-hatch restatements removed (they live in the parameter schema), the "only way to read/write" line removed (it duplicates the engaged-mode policy text and is false in AUTO mode), and the no-poll boilerplate compressed
- Delivered background subagent results now render like bg-bash's finished-job rows: a single capped ✓/✗ status line on the purple `customMessage` background with output padding, click- or ctrl+o-expandable to the full delivered text
- Delegate tool render no longer shows the task/instruction text in the call row (agent names only); the collapsed result is a compact per-agent status line, and ctrl+o expansion shows the full task text untruncated plus the agent's output
- Async delegate acceptance (the "Accepted run N" result) renders as a compact per-run row (◐ Run N — agent · accepted) instead of a full plain-text block; ctrl+o expands to the full task text. The no-poll instruction stays in the model-facing text only and is never rendered
- Delivered run-result rows now show the originating task (dimmed, untruncated) with blank-line spacing between header, task, output, and metadata in the expanded view
- Orchestrator AUTO notifications (startup notice and `/orchestrator` disengage) now use info severity instead of warning — AUTO is an intentional state, not a problem
## [0.4.0] - 2026-10-06

### Changed

- Blocked-tool matchers that pi's `--exclude-tools` accepts (exact names, `*` globs) now pass through verbatim to the child spawn flag (ADR-0017), so the child's own registry filters them — covering tools the parent's registry cannot see; `ext:<id>` and `?` matchers still expand parent-side, and the child-side gate remains the backstop
- Require pi ≥ 1.0.4 (`@earendil-works/*` peer dependencies), the first version whose `--exclude-tools` accepts `*` patterns

### Added

- Agent frontmatter `tools` and `blockTools` now accept `*` patterns, passed to pi's `--tools`/`--exclude-tools` (pi ≥ 1.0.4); documented only — the values were already forwarded unmodified. Note: pi ≥ 1.0.4's `--tools` keeps MCP tools unless an entry starts with `mcp__`, so a restricted child gains MCP tools it did not have on older pi — add `mcp__*` to `tools` (or a `blockTools` entry) to keep them out

## [0.3.2] - 2026-09-30

### Fixed

- Declare host-provided `typebox` in `peerDependencies` and drop the unused `@sinclair/typebox` dependency, fixing pi's extension-loader warnings

## [0.3.1] - 2026-09-29

### Fixed

- Update agents content

## [0.3.0] - 2026-09-28

### Added

- Per-agent thinking levels and per-builtin fleet overrides

## [0.2.2] - 2026-09-25

### Fixed

- Ensure default tools are set back when toggling mode
- Minor UI text case change

## [0.2.1] - 2026-09-25

### Changed

- Tag release (no functional changes on top of 0.2.0)

## [0.2.0] - 2026-09-25

### Added

- Config-level async default via `orchestrator.jsonc` `async` key (ADR-0016)
- Async-default delegation (ADR-0014) and JSONC config support (ADR-0015)

### Changed

- Move extension sources to `src/`; root keeps project metadata

## [0.1.3] - 2026-09-23

### Changed

- Test against pi 0.87.1

## [0.1.2] - 2026-09-11

### Added

- CI/CD for test and publish
- TypeScript lint support

### Fixed

- Harden the Policy text flow in system prompt

## [0.1.1] - 2026-09-09

### Added

- Fleet widget labeled engaged/auto from real gate state

### Fixed

- RPC: settle only the waiter whose response arrived
- Fleet: render working subagents as running instead of failed

## [0.1.0] - 2026-09-06

### Added

- Optional persistent session for subagents

### Changed

- Harden the valid agent discovery

## [0.0.8] - 2026-09-03

### Changed

- Tag release (prompt inheritance pipeline stabilization)

## [0.0.7] - 2026-09-02

### Added

- Allow subagent to inherit parent prompt
- Forward parent prompt child-side with stable session ids
- Delta-strip duplicated parent segments from forwarded prompt

### Changed

- Align peerDependencies with pi packaging requirements

### Fixed

- Fleet: display tool-bearing turn count to match TUI tool calls

## [0.0.6] - 2026-09-02

### Added

- Child tool gating with blocklist expansion and extension control
- Include touched file paths in delegate results

### Changed

- Derive autoKeepExtensions behavior from keepTools emptiness

### Fixed

- Fleet: unique per-invocation keys so concurrent delegate calls don't collide

## [0.0.1] - 2026-09-01

### Added

- First version of the project: orchestrator extension for pi with fleet delegation, unit tests, ADRs, and npm packaging

[0.7.0]: https://github.com/saifymatteo/pi-orchestrator/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/saifymatteo/pi-orchestrator/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/saifymatteo/pi-orchestrator/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/saifymatteo/pi-orchestrator/compare/v0.3.2...v0.4.0
[0.3.1]: https://github.com/saifymatteo/pi-orchestrator/compare/v0.3.0...v0.3.1
[0.3.2]: https://github.com/saifymatteo/pi-orchestrator/compare/v0.3.1...v0.3.2
[0.3.0]: https://github.com/saifymatteo/pi-orchestrator/compare/v0.2.2...v0.3.0
[0.2.2]: https://github.com/saifymatteo/pi-orchestrator/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/saifymatteo/pi-orchestrator/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/saifymatteo/pi-orchestrator/compare/v0.1.3...v0.2.0
[0.1.3]: https://github.com/saifymatteo/pi-orchestrator/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/saifymatteo/pi-orchestrator/compare/v0.1.1...v0.1.2
[0.8.0]: https://github.com/saifymatteo/pi-orchestrator/compare/v0.7.0...v0.8.0
[0.9.0]: https://github.com/saifymatteo/pi-orchestrator/compare/v0.8.0...v0.9.0
[0.10.0]: https://github.com/saifymatteo/pi-orchestrator/compare/v0.9.0...v0.10.0
[0.11.0]: https://github.com/saifymatteo/pi-orchestrator/compare/v0.10.0...v0.11.0
