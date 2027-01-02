# Budget checkpoint: let the orchestrator extend a running Worker

> Changed by [ADR-0024](0024-keep-workers-on-escape.md): tools are blocked at budget + 5, and the hard kill comes at budget + 10.

Status: experiment. Review `extend` use in the session logs about two weeks after release; remove the feature if the orchestrator does not use it, as `steer` was removed in ADR-0022.

In one long session (22 Worker runs on multi-step TDD tickets), 14 runs reached the default 50-turn budget and got the ADR-0006 wrap-up steer. None was hard-killed, but 6 came back `blocked` partway through a step, sometimes with a failing test left uncommitted. The orchestrator then resumed the Worker or started a fresh one that had to read everything again. The budget fired on a fixed count, while the orchestrator, which knew the size of the ticket, learned about it only from the Result.

ADR-0022 removed `steer` because nothing triggered the orchestrator to use it. This decision adds a trigger: a real event, the budget, rather than polling.

## Decision

- **Notice at 80% of the budget.** For an async run, the parent gets a pushed custom message when a Worker finishes turn `floor(0.8 × budget)`. The message type is `orchestrator-budget-notice`. It goes as a steer, so it lands while the orchestrator is busy, and it starts a turn when the orchestrator is idle.
- **Notice content.** The run, the turns used out of the budget, and the elapsed time. The last 5 tool calls, with each argument cut to 80 characters. The last 400 characters of the Worker's text. The transcript shows it as one collapsed line. The Worker does not pause.
- **One new action: `{action: "extend", runId, turns}`.** It raises the live run's budget; the wrap-up steer and the hard kill move with it, and a new notice fires at 80% of the new budget if that turn is still ahead. Ignoring the notice keeps ADR-0006 unchanged: wrap-up at the budget, hard kill 5 turns later.
- **Limit: 3× the run's base budget.** `extend` clamps to it and refuses once it is reached, so an orchestrator that keeps extending cannot bring back the runaway Workers ADR-0006 exists to stop.
- **Too late is refused.** `extend` after the wrap-up steer, or on a finished run, returns an error that points to `resume` (ADR-0022).
- **Config:** `budgetCheckpoint` (default `true`) turns the notice off. Blocking runs and chains get no notice: the orchestrator is waiting inside the tool call and cannot answer.

## Considered options

- **Pause the Worker at the budget until the orchestrator answers:** needs a timeout rule, and the stall watchdog would kill an idle Worker. Rejected: notifying early and continuing means silence gives exactly today's behaviour.
- **A `maxTurns` per dispatch:** cheaper, but the orchestrator guesses before the work starts. The notice decides with real progress in view.
- **A lean notice (tool names and one sentence):** cheaper in context, but leaves the orchestrator to guess whether the Worker is making progress. Rejected in favour of tool arguments and recent text.
- **A "wrap up now" action:** ignoring the notice already does it at the budget, and `cancel` exists for a Worker that is clearly lost.
