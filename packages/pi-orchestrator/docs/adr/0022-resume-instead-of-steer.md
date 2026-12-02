# Resume finished Workers instead of steering running ones

0.15.0 added `{action: "steer"}` (redirect a running Worker) and extended `{action: "status"}` (turns and latest tool call). Across every saved session on the maintainer's machine, `delegate` was called 11 times and neither action once. That follows from the design: async dispatch (ADR-0014) tells the orchestrator to end its turn and wait for pushed Results, so while Workers run the orchestrator is idle and has no trigger to inspect or redirect them. The first thing it learns about a run is its Result, and by then `steer` refuses.

The report verdict (`done` / `question` / `blocked`) made the real gap visible: a Worker that asks a `question` has already exited, and answering it meant a fresh Worker re-reading everything.

## Decision

- **Add `resume`.** `{agent, task, resume: <Subagent session path>}` spawns a child that loads the finished session through RPC `switch_session` and receives `task` as the orchestrator's reply. Single mode only; the path must appear in a Result on the current parent branch (the ADR-0011 header link is best-effort and missing on about a third of real Worker sessions, so it cannot be the proof); one live continuation per session. A failed load fails the run rather than sending the reply into an empty session.
- **Remove `status` and `steer`.** The user talks only to the orchestrator, and the orchestrator talks to Workers through dispatch and Results. Run ids for `cancel` and `retry-delivery` come from the acceptance and Result headers. The internal turn-budget grace steer (ADR-0006) stays: it is lifecycle policy, not a supervision channel.

## Considered options

- **A blocking `ask` tool inside the Worker** that waits for a steer reply: keeps the live process but idles it, and the stall watchdog would kill it after 10 minutes. Rejected for resume, which spends nothing while the orchestrator decides.
- **Proactive "Worker looks stuck" pushes** to give `steer` a trigger: more machinery for a channel nobody used. Not taken.
