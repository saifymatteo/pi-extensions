# Keep async Workers on Escape, and block tools before the hard kill

Changes [ADR-0006](0006-two-stage-turn-budget.md) and [ADR-0023](0023-budget-checkpoint.md) (the stages past the budget), and what [ADR-0014](0014-async-default-delegation.md), [ADR-0020](0020-live-session-run-lifecycle.md) and [ADR-0021](0021-shared-wait-agent-leases.md) say about Escape.

Two rules cost finished work. Escape stopped the whole fleet, so a user who interrupted one answer of the orchestrator also lost Workers that had run for 45 minutes. And a Worker that missed the wrap-up message was killed 5 turns later in the middle of its work, so its Result had no report.

## Decision

- **Escape ends only the orchestrator's turn.** Async runs, queued ones included, go on and deliver their Results. A claimed run stays claimed. Ending the session still stops the whole fleet and suppresses its pushes.
- **One Result per submission.** Escape clears pi's follow-up queue, so held Results stay with the owner until the next boundary. The owner also submits after a manual compaction, which ends without `agent_settled`.
- **A blocking call stops its own runs on Escape.** The orchestrator waits inside that call, so nobody would receive the Result. Chains are blocking, so they stop too. Async runs of other calls go on.
- **`/orchestrator stop <run>|all` is the user's stop.** Each stopped run delivers a cancelled Result that says `Stopped by the user.`, so the orchestrator does not wait for a report.
- **Three stages past the turn budget.** At the budget, the wrap-up message. At budget + 5, every tool is blocked, so the only move left is the report. At budget + 10, the hard kill, unless that turn is the report.
- **The block is a file.** The parent passes a path in `PI_ORCHESTRATOR_TOOL_BLOCK_FILE` and creates the file at budget + 5. The gate in the child checks for it before each tool call. `extend` works only before the wrap-up, so the block never has to be lifted.
- **A resumed Worker hears of its new budget.** Its session still has the message that told it to stop.

## Considered options

- **Keep Escape as the fleet stop and add a setting:** two meanings for one key, and the costly one as the default. Rejected.
- **Block tools with an RPC command:** RPC has no command for it, and a message would only ask. Rejected for the file, which the existing child gate can enforce.

## Consequences

- After Escape, a Worker that reports starts a new turn of the orchestrator. If its Result was already waiting, that turn starts at once.
- Escape can still clear a queued budget notice. The run then follows the normal stages.
- A child that does not load pi-orchestrator has no gate. For it the hard kill comes 5 turns later than before.
