# pi-flow

![/flow implement opened a new session on build-model with high thinking](screenshot.png)

*`/flow implement <spec-url> start with the route`: a new session on the implement model with high thinking. Your text is the user message; the phase instructions and spec URL follow in a `flow` message.*

`/flow <phase> [args]` runs one step of a plan → spec → implement → review workflow: it opens a new session, switches the model and thinking level, and sends the phase's prompt. The task and spec URLs carry over between phases, so you paste them once.

## Skills

The built-in phases call skills from [Matt Pocock's skills](https://github.com/mattpocock/skills). pi-flow does not ship them. Install them before you use the built-in phases:

```sh
npx skills add mattpocock/skills --skill grill-with-docs to-spec to-tickets implement-spec grilling domain-modeling tdd code-review setup-matt-pocock-skills
```

| Phase | Skill | Intended behaviour |
| --- | --- | --- |
| `grill` | `grill-with-docs` | Interviews you about the plan and writes ADRs and a glossary as it goes. |
| `spec` | `to-spec` | Turns the planning talk into a spec on your issue tracker. |
| `implement` | `implement-spec` | Builds the spec and its tickets on one branch, with one subagent for each ticket. |

These skills need two more things:
- **An issue tracker.** Run `/skill:setup-matt-pocock-skills` once per repo to choose one.
- **Subagents.** `implement-spec` runs them, so install a Pi extension that provides them.

The command also installs the skills these call (`grilling`, `domain-modeling`, `tdd`, `code-review`) and `setup-matt-pocock-skills`.

To use other skills, change the phase's `prompt` in `flow.json` (see Settings). Name your own skill with `/skill:<name>`, or write the instructions in the prompt with no skill. `review`, `bug` and the `handoff` example use no skill.

## Running locally

From the monorepo root:

```sh
pi -e ./packages/pi-flow
```

**Warning:** this extension uses your existing Pi resources and settings unless you load it in an isolated home (see the root README). Do not load two copies of the same extension.

## Commands

| Command | Does |
| --- | --- |
| `/flow grill <task-url> [notes]` | New session, then `/skill:grill-with-docs` with your arguments. Starts fresh work. The phase ends at a confirmed plan: the agent stops there and you start the next phase. |
| `/flow spec` | In the current session, at the end of planning: `/skill:to-spec`. Whether it also writes tickets is your choice: see Settings. |
| `/flow implement <spec-url> [ticket-urls...]` | New session, then `/skill:implement-spec` with the spec URL, and the ticket URLs when you give them. |
| `/flow review` | New session that reviews the branch against the spec (or the original report), fixes faults and opens a PR. |
| `/flow handoff [request]` | Example phase for your `flow.json` (below): new session on the current model that continues the work of this one from its transcript. |
| `/flow bug [report]` | New session that fixes a bug on a branch and commits. Starts fresh work. |

`/flow` reads nothing back from a run. The spec URL crosses to the implement session by hand, because which issue is the spec cannot be told from the agent's output.

A phase without a `model` runs on the current model, and its new session keeps the current thinking level unless the phase sets `thinking`. An unknown or unauthenticated model stops the phase with an error rather than falling back to the current one.

What you type after the phase name is sent as your own message, exactly as typed (with the phase's `/skill:` command in front, if it has one). The phase's instructions, URLs and image paths follow as a separate `flow` message. Type nothing and the `flow` message starts the turn alone.

Screenshots pasted with Alt+V (pi-clipboard-image) on the `/flow` line itself, such as `/flow bug checkout total wrong [Image #1]`, go with your message; their file paths go with the instructions.

If a phase needs something you have not given (`/flow bug` with no report, `/flow implement` with no saved spec), nothing is sent and `/flow <phase> ` goes back in the editor. Add the text, a screenshot or an `.eml` path, then press Enter.

No phase messages people. A PR is the furthest any built-in phase goes.

## Settings

`<agent-dir>/extensions/flow.json` (created with the built-in phases on first load; schema in [`schemas/flow.schema.json`](schemas/flow.schema.json)). The built-in phases have no models, so they run on the current model. Set `model` on a phase to pin it, for example:

```json
{
  "phases": {
    "grill": { "start": true, "model": "claude-code/claude-fable-5-2", "thinking": "high", "prompt": "/skill:grill-with-docs {args}" },
    "spec": { "newSession": false, "prompt": "/skill:to-spec {args?}\nThen write tickets with the to-tickets skill when the work needs more than one. End with the `/flow implement <spec-url>` line to copy." },
    "implement": { "model": "claude-code/claude-opus-5-5", "thinking": "high", "prompt": "/skill:implement-spec {args?}\nSpec: {spec}\n{tickets?}" }
  }
}
```

A phase that continues the current work in a fresh context, on the same model. `{transcript}` is the current session as plain text: no thinking, and tool results cut to 2,000 characters. It is much smaller than the session file. This example hands it to a subagent; without subagents, tell the agent to read it in parts instead.

```json
"handoff": {
  "prompt": "{args?}\nContinue the work from the previous session.\nTranscript: {transcript}\nDelegate a scout to read the transcript and return: the goal, decisions made and why, files touched, what is done, what is left, and any open questions, each with the line numbers it came from. If the brief is weak or lacks a detail you need, search the transcript yourself with rg and read only the short parts you need. Then continue with the request above, or with the next open step when there is no request."
}
```

The built-in prompts name a skill and little else. Which skills a phase uses, and any instruction that joins them (as the `spec` line above joins spec and tickets), belong in your file. A phase in the file replaces the built-in phase of the same name, and new names add phases. Edits apply on the next `/flow` without `/reload`.

## Privacy and operations

Stores the flow state (task URL, spec URL, previous session path) as a `flow` custom entry in the session file. Makes no network calls of its own.

A phase that uses `{transcript}` writes the current session as plain text to `<os-tmpdir>/pi-flow/<session-id>.txt`. The file holds what the session file holds, minus thinking and the end of long tool results. Your OS clears its temp dir; pi-flow does not delete the file.
