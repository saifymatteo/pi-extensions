/**
 * The `delegate` tool — the orchestrator's only path to real work.
 *
 * Spawns child `pi` processes (--mode rpc --no-session) with isolated
 * contexts and the FULL toolset. Children carry PI_ORCHESTRATOR_CHILD=1 so
 * the extension self-disables inside them (flat orchestration, ADR-0002).
 *
 * RPC mode (pi's RPC documentation, `pi --mode rpc`): commands are JSON
 * lines written to the child's
 * stdin (one `prompt` command kicks off the task; `steer` delivers the
 * turn-budget grace message), events stream back as JSON lines on stdout.
 * stdin MUST be a held-open pipe ("pipe"): unlike json -p print mode,
 * RPC mode reads commands from stdin and does NOT wait for EOF, so there
 * is no deadlock — and holding it open is required to send the prompt.
 * Success is STATE-based (agent_settled), not exit-code-based: RPC mode
 * never exits on its own, so the orchestrator kills the child after
 * settle (exit code is informational only).
 *
 * Orphan safety (user requirement: no background agents after pi dies):
 *   - Children get a held-open stdin pipe (see above); a runaway child is
 *     reaped by the turn budget (hard kill at maxTurns + 10), the stall
 *     watchdog (hard kill after stallTimeoutMs of silence, ADR-0006),
 *     or shutdown.
 *   - Child-side watchdog (installed in index.ts) polls the parent PID and
 *     exits the child when the parent disappears (catches SIGKILL within 5s).
 *   - Normal paths: session_shutdown kills children; Esc kills only those of a
 *     blocking call (ADR-0024).
 */

import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentToolResult, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Message } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getMarkdownTheme, withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import { Box, Container, Markdown, Spacer, Text, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import type { AgentConfig } from "./agents.ts";
import { toolMatchesAnyMatcher } from "./config.ts";
import { VERDICT_INSTRUCTION, getFinalOutput, resultVerdict, verdictSuffix } from "./verdict.ts";
import { CANCELLED_BY_ORCHESTRATOR, createRunWatcher, STOPPED_BY_USER, type RunDelivery, type RunHandle, type RunWatcher, type RunWatcherStartInput, type RunningTask } from "./run-lifecycle.ts";
export { createRunWatcher, type RunDelivery, type RunWatcher } from "./run-lifecycle.ts";

const MAX_PARALLEL_TASKS = 8;
const PER_TASK_OUTPUT_CAP = 50 * 1024;
/** Turn budget default (ADR-0006); overridden by orchestrator.json `maxTurns`
 *  (via deps.getMaxTurns) or per-agent frontmatter `maxTurns`. */
const DEFAULT_MAX_TURNS = 50;
/** Turns past the budget at which the child's tools are blocked, and at which
 *  it is killed (ADR-0024). */
const TOOL_BLOCK_GRACE = 5;
const HARD_KILL_GRACE = 10;
/** Budget checkpoint (ADR-0023): notice at this share of the budget; `extend`
 *  can raise the budget up to LIMIT × the run's base budget. */
const BUDGET_CHECKPOINT_SHARE = 0.8;
const BUDGET_LIMIT_FACTOR = 3;
const CHECKPOINT_TOOL_CALLS = 5;
const CHECKPOINT_ARG_CHARS = 80;
const CHECKPOINT_TEXT_CHARS = 400;
const RUN_FINISHED = "The run has finished. Pass its session path as `resume` instead.";

/** Max wait for one RPC command response during sub-session setup (ADR-0011).
 *  get_state/new_session answered in <1s in probes; setup is best-effort and
 *  must never delay a healthy spawn by more than this. */
const RPC_SETUP_TIMEOUT_MS = 10_000;

/** Stall watchdog default (ADR-0006): orchestrator.json `stallTimeoutMs`
 *  (via deps.getStallTimeoutMs) overrides this. */
const DEFAULT_STALL_TIMEOUT_MS = 600_000;
/** How often the stall watchdog checks for silence. */
const STALL_CHECK_INTERVAL_MS = 15_000;

// ── Fleet widget state (live subagent progress) ─────────────────────────────

/** Guard idle repaint while execution or an unresolved Result is visible. */
export function hasRunningTasks(): boolean {
	return (activeWatcher?.snapshot().length ?? 0) > 0;
}

/** Monotonic sequence distinguishing concurrent delegate invocations. */
let fleetRunSeq = 0;

/** Next unique per-invocation run id (incremented on every delegate call). */
export function nextFleetRunId(): number {
	return ++fleetRunSeq;
}

/** Unique widget key for a delegate invocation (mode + run id). */
export function fleetKey(runId: number, mode: "single" | "parallel" | "chain", index?: number): string {
	if (mode === "single") return `single:${runId}`;
	return mode === "parallel" ? `task${runId}:${index}` : `chain${runId}:${index}`;
}

/** Current live-task snapshot (fleet widget data source; tests + status UI). */
export function fleetTasksSnapshot(): RunningTask[] {
	return activeWatcher?.snapshot() ?? [];
}

export function formatTokens(count: number): string {
	if (count < 1000) return count.toString();
	if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1000000) return `${Math.round(count / 1000)}k`;
	return `${(count / 1000000).toFixed(1)}M`;
}

/** Longest agent name shown in a fleet widget line before hard truncation. */
const MAX_AGENT_NAME_WIDTH = 12;
/** Task summary cap in a fleet widget line (ellipsis included). */
const MAX_TASK_SUMMARY_CHARS = 40;

function truncateWithEllipsis(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Shared header content; each UI decides whether to join or split the rows. */
export function fleetHeaderLines(tasks: RunningTask[]): [string, string] {
	const modes = new Set(tasks.map((t) => t.mode));
	const mode = modes.size === 1 ? tasks[0].mode : "mixed";
	const count = (state: string) => tasks.filter((t) => t.state === state).length;
	const running = tasks.filter((t) => !t.state || t.state === "running").length;
	const counts = [`${running} running`];
	if (count("queued")) counts.push(`${count("queued")} queued`);
	if (count("delivery-pending")) counts.push(`${count("delivery-pending")} delivery pending`);
	if (count("delivery-failed")) counts.push(`${count("delivery-failed")} delivery failed`);
	return [`⏳ Fleet · ${mode}`, counts.join(" · ")];
}

/** Detailed transcript-area widget, including task excerpts. */
export function renderFleetLines(tasks: RunningTask[], agentNames: string[], orchestratorMode: OrchestratorMode): string[] {
	if (tasks.length === 0) return idleFleetWidgetLines(agentNames, orchestratorMode);
	const lines: string[] = [fleetHeaderLines(tasks).join(" · ")];
	// Pad to the longest current name (capped) for column alignment; names past
	// the cap are truncated so the columns can never blow past it either.
	const nameWidth = Math.min(MAX_AGENT_NAME_WIDTH, Math.max(...tasks.map((t) => t.agent.length)));
	for (const task of tasks) {
		const name =
			task.agent.length > MAX_AGENT_NAME_WIDTH
				? task.agent.slice(0, MAX_AGENT_NAME_WIDTH)
				: task.agent.padEnd(nameWidth);
		const summary = truncateWithEllipsis(task.task, MAX_TASK_SUMMARY_CHARS);
		if (task.state && task.state !== "running") {
			lines.push(`  ${name} · ${task.state.replaceAll("-", " ")}${verdictSuffix(task.verdict)} · "${summary}"`);
			continue;
		}
		lines.push(
			`  ${name} · turn ${task.toolTurns} · ctx ${formatTokens(task.contextTokens)}` +
				` · ↑${formatTokens(task.inputTokens)} ↓${formatTokens(task.outputTokens)} · "${summary}"`,
		);
	}
	return lines;
}

function updateFleetWidget(
	ctx: { ui: { setWidget(id: string, lines: string[] | undefined, opts?: unknown): void } },
	agentNames: string[],
	orchestratorMode: OrchestratorMode,
	tasks: RunningTask[],
): void {
	if (!ctx.ui?.setWidget) return;
	ctx.ui.setWidget("orchestrator-fleet", renderFleetLines(tasks, agentNames, orchestratorMode));
}

export function clearFleetWidget(ui: { setWidget(id: string, lines: string[] | undefined, opts?: unknown): void }): void {
	try {
		ui.setWidget("orchestrator-fleet", undefined);
	} catch {
		/* not in TUI */
	}
}

/**
 * Orchestrator state as shown in the fleet widget (ADR-0003). The label must
 * never claim more than the gate actually does: `engaged` only when forcing is
 * on (allow-list + policy active), `auto` when it is not — a disengaged
 * orchestrator still answers `delegate`, the model just keeps its full toolset
 * and delegates by choice. Before this, the idle line claimed `engaged` in both
 * states, which read as a broken gate.
 */
export type OrchestratorMode = "engaged" | "auto";

export function idleFleetWidgetLines(agentNames: string[], orchestratorMode: OrchestratorMode): string[] {
	return [`Orchestrator: ${orchestratorMode.toUpperCase()} · Fleet: ${agentNames.join(", ") || "(empty)"}`];
}

// The registered session's owner is the only fleet lifetime authority.
let activeWatcher: RunWatcher | undefined;

export function abortActiveRuns(): void {
	activeWatcher?.abortAll();
}

/** The runs that the user can stop: queued or running. */
export function liveRuns(): Array<{ runId: number; agent: string; task: string }> {
	return (activeWatcher?.entries() ?? []).filter((run) => run.state === "queued" || run.state === "running");
}

/** Stop one run or all for the user. Each Result is still delivered, so the
 *  orchestrator learns of it. Returns the ids that were stopped. */
export function stopRuns(target: number | "all"): number[] {
	const ids = liveRuns().map((run) => run.runId).filter((id) => target === "all" || id === target);
	// The newest first: a freed slot must not start a run that is about to stop.
	return ids.reverse().filter((id) => activeWatcher?.cancel(id, STOPPED_BY_USER).ok).reverse();
}

const NL = String.fromCharCode(10);

/** One RPC response line from a child (rpc.md): `{ id, type: "response",
 *  success, data?, error? }`. Loose by design — pi owns the payload shape. */
export interface RpcResponse {
	id?: string;
	type?: string;
	success?: boolean;
	error?: string;
	data?: any;
	[key: string]: unknown;
}

/**
 * Id-matched RPC response waiters for one child process (ADR-0011).
 *
 * Extracted out of `runSingleAgent` on purpose. The sub-session helper used to
 * be declared *inside* the run's exit-promise executor, whose `resolve` was in
 * lexical scope; the helper called that `resolve` instead of its own, so the
 * first `get_state` response ended the entire run — `exitCode` became the
 * response object, the result collapsed to "(no output)", and the child was
 * never killed. Here there is no outer resolver to capture: a waiter can only
 * ever settle its own promise.
 */
export interface RpcWaiters {
	/** Send `cmd` with `id` attached and wait for the response carrying that id.
	 *  Resolves `null` on timeout or `flush()` — never rejects (setup is
	 *  best-effort and must not fail the run). */
	command(cmd: Record<string, unknown>, id: string): Promise<RpcResponse | null>;
	/** Route one incoming response: settles the waiter registered for
	 *  `event.id`, if any. Returns whether it matched, so callers keep their own
	 *  handling of the same line. Unknown ids are ignored (return false). */
	deliver(event: { id?: string } | null | undefined): boolean;
	/** Unblock every pending waiter with `null` (child gone / run aborted). */
	flush(): void;
	/** Outstanding waiters (tests, diagnostics). */
	pending(): number;
}

export function createRpcWaiters(
	send: (obj: Record<string, unknown>) => void,
	timeoutMs: number,
): RpcWaiters {
	const waiters = new Map<string, (resp: RpcResponse | null) => void>();

	const settle = (id: string, resp: RpcResponse | null): boolean => {
		const waiter = waiters.get(id);
		if (!waiter) return false;
		waiters.delete(id);
		waiter(resp);
		return true;
	};

	return {
		command(cmd: Record<string, unknown>, id: string): Promise<RpcResponse | null> {
			return new Promise<RpcResponse | null>((resolveCmd) => {
				const timer = setTimeout(() => settle(id, null), timeoutMs);
				timer.unref?.();
				waiters.set(id, (resp) => {
					clearTimeout(timer);
					resolveCmd(resp);
				});
				send({ id, ...cmd });
			});
		},
		deliver(event: { id?: string } | null | undefined): boolean {
			if (!event || typeof event.id !== "string") return false;
			if (/^\d+$/.test(event.id)) return false;
			return settle(event.id, event as RpcResponse);
		},
		flush(): void {
			for (const id of Array.from(waiters.keys())) settle(id, null);
		},
		pending(): number {
			return waiters.size;
		},
	};
}


/**
 * Send an RPC command to the child's stdin (JSON + newline, per rpc.md).
 * EPIPE-safe: the child may have died or closed stdin between checks.
 */
function sendRpc(proc: ChildProcess, obj: Record<string, unknown>): void {
	try {
		proc.stdin?.write(`${JSON.stringify(obj)}\n`);
	} catch {
		/* child gone / stream destroyed — nothing to send to */
	}
}

/**
 * Strict JSONL reader per rpc.md's framing rules: split on `\n` ONLY, strip a
 * trailing `\r`, flush any trailing bytes on stream end. StringDecoder keeps
 * multi-byte UTF-8 characters split across chunks intact. Deliberately NOT
 * Node readline, which also splits on U+2028/U+2029 — valid inside JSON
 * strings — and would corrupt the protocol.
 */
function attachJsonlReader(stream: NodeJS.ReadableStream, onLine: (line: string) => void): void {
	const decoder = new StringDecoder("utf8");
	let buffer = "";

	stream.on("data", (chunk: Buffer | string) => {
		buffer += typeof chunk === "string" ? chunk : decoder.write(chunk);
		while (true) {
			const newlineIndex = buffer.indexOf("\n");
			if (newlineIndex === -1) break;
			let line = buffer.slice(0, newlineIndex);
			buffer = buffer.slice(newlineIndex + 1);
			if (line.endsWith("\r")) line = line.slice(0, -1);
			onLine(line);
		}
	});

	stream.on("end", () => {
		buffer += decoder.end();
		if (buffer.length > 0) {
			onLine(buffer.endsWith("\r") ? buffer.slice(0, -1) : buffer);
		}
	});
}

// ── Display helpers (adapted from pi's subagent example) ────────────────────

function formatUsageStats(
	usage: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
		cost: number;
		contextTokens?: number;
		turns?: number;
	},
	model?: string,
): string {
	const parts: string[] = [];
	if (usage.turns) parts.push(`${usage.turns} turn${usage.turns > 1 ? "s" : ""}`);
	if (usage.input) parts.push(`↑${formatTokens(usage.input)}`);
	if (usage.output) parts.push(`↓${formatTokens(usage.output)}`);
	if (usage.cacheRead) parts.push(`R${formatTokens(usage.cacheRead)}`);
	if (usage.cacheWrite) parts.push(`W${formatTokens(usage.cacheWrite)}`);
	if (usage.cost) parts.push(`$${usage.cost.toFixed(4)}`);
	if (usage.contextTokens && usage.contextTokens > 0) parts.push(`ctx:${formatTokens(usage.contextTokens)}`);
	if (model) parts.push(model);
	return parts.join(" ");
}

function formatToolCall(
	toolName: string,
	args: Record<string, unknown>,
	themeFg: (color: any, text: string) => string,
): string {
	const shortenPath = (p: string) => {
		const home = os.homedir();
		return p.startsWith(home) ? `~${p.slice(home.length)}` : p;
	};

	switch (toolName) {
		case "bash": {
			const command = (args.command as string) || "...";
			const preview = command.length > 60 ? `${command.slice(0, 60)}...` : command;
			return themeFg("muted", "$ ") + themeFg("toolOutput", preview);
		}
		case "read": {
			const rawPath = (args.file_path || args.path || "...") as string;
			const filePath = shortenPath(rawPath);
			const offset = args.offset as number | undefined;
			const limit = args.limit as number | undefined;
			let text = themeFg("accent", filePath);
			if (offset !== undefined || limit !== undefined) {
				const startLine = offset ?? 1;
				const endLine = limit !== undefined ? startLine + limit - 1 : "";
				text += themeFg("warning", `:${startLine}${endLine ? `-${endLine}` : ""}`);
			}
			return themeFg("muted", "read ") + text;
		}
		case "write": {
			const rawPath = (args.file_path || args.path || "...") as string;
			const filePath = shortenPath(rawPath);
			const content = (args.content || "") as string;
			const lines = content.split("\n").length;
			let text = themeFg("muted", "write ") + themeFg("accent", filePath);
			if (lines > 1) text += themeFg("dim", ` (${lines} lines)`);
			return text;
		}
		case "edit": {
			const rawPath = (args.file_path || args.path || "...") as string;
			return themeFg("muted", "edit ") + themeFg("accent", shortenPath(rawPath));
		}
		case "ls": {
			const rawPath = (args.path || ".") as string;
			return themeFg("muted", "ls ") + themeFg("accent", shortenPath(rawPath));
		}
		case "find": {
			const pattern = (args.pattern || "*") as string;
			const rawPath = (args.path || ".") as string;
			return themeFg("muted", "find ") + themeFg("accent", pattern) + themeFg("dim", ` in ${shortenPath(rawPath)}`);
		}
		case "grep": {
			const pattern = (args.pattern || "") as string;
			const rawPath = (args.path || ".") as string;
			return (
				themeFg("muted", "grep ") +
				themeFg("accent", `/${pattern}/`) +
				themeFg("dim", ` in ${shortenPath(rawPath)}`)
			);
		}
		default: {
			const argsStr = JSON.stringify(args);
			const preview = argsStr.length > 50 ? `${argsStr.slice(0, 50)}...` : argsStr;
			return themeFg("accent", toolName) + themeFg("dim", ` ${preview}`);
		}
	}
}

interface UsageStats {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
	contextTokens: number;
	turns: number;
	/** Tool-bearing turns (widget display); `turns` stays raw for the budget. */
	toolTurns: number;
}

export interface SingleResult {
	agent: string;
	/** "project" = discovered from the project tree (project agents win on collision). */
	agentSource: "user" | "builtin" | "project" | "unknown";
	task: string;
	/** Informational only: RPC children are SIGTERMed intentionally after settle. */
	exitCode: number;
	/** False until the child reached agent_settled (state-based success). */
	completedNormally: boolean;
	messages: Message[];
	stderr: string;
	usage: UsageStats;
	model?: string;
	stopReason?: string;
	errorMessage?: string;
	step?: number;
	/** Persistent sub-session (ADR-0011): the child's pi session file and id,
	 *  captured via RPC get_state before the task prompt. Undefined when
	 *  persistence is off or the child died before session setup completed. */
	sessionFile?: string;
	sessionId?: string;
}

export interface SubagentDetails {
	mode: "single" | "parallel" | "chain" | "accepted";
	results: SingleResult[];
	/** Async run bookkeeping (ADR-0014): deliveries echo the acceptance's run id. */
	runId?: number;
	/** Stable identity across explicit delivery retries, scoped to this owner. */
	deliveryId?: string;
	cancelled?: boolean;
	/** Async acceptance (ADR-0014): the dispatched runs awaiting delivery, so
	 *  the acceptance render can show agent + full task instead of the raw
	 *  truncated instruction text. */
	accepted?: Array<{ runId: number; agent: string; task: string; state?: string }>;
}

/**
 * True when a turn carried tool activity: non-empty `toolResults` (turn_end
 * carries them, pi extensions.md) or toolCall parts in the assistant message
 * (same detection getDisplayItems uses). The fleet widget counts only
 * tool-bearing turns so it matches the TUI's tool-call view; the turn budget
 * keeps counting raw turns (ADR-0006).
 */
export function isToolTurn(message: Message | undefined, toolResults?: readonly unknown[]): boolean {
	if (toolResults && toolResults.length > 0) return true;
	if (!message || message.role !== "assistant") return false;
	return message.content.some((part) => part.type === "toolCall");
}


/**
 * Failure is state-based, never exit-code-based: RPC children are killed
 * (SIGTERM) right after agent_settled, so their exit code is not meaningful.
 */
/** Stop reasons that mean the run ended badly (as opposed to transiently, e.g.
 *  the child's mid-run `"toolUse"`). */
const FAILURE_STOP_REASONS = new Set(["error", "aborted", "turn-budget-exhausted", "stall-timeout"]);

type FailureSignals = Pick<SingleResult, "completedNormally" | "stopReason">;

function isFailedResult(result: FailureSignals): boolean {
	return !result.completedNormally || (!!result.stopReason && FAILURE_STOP_REASONS.has(result.stopReason));
}

/**
 * A failure signal that is final even while the run is still in flight: an
 * explicit failure stop reason, or an error message. An unsettled result with
 * neither is not a failure — it is a task that is still working.
 */
function isDefinitiveFailure(result: SingleResult): boolean {
	return (!!result.stopReason && FAILURE_STOP_REASONS.has(result.stopReason)) || !!result.errorMessage;
}

// ── Run/task display status (fleet widget + tool block icons) ───────────────

/**
 * Display state of one task. `running` is the not-yet-settled state, encoded by
 * the `exitCode: -1` sentinel that both parallel placeholders and live partial
 * emissions carry (see `emitUpdate`) — a real child exit code is never -1.
 *
 * `callIsPartial` is the renderer-side backstop: while pi renders an in-flight
 * tool call, an unsettled task with no definitive failure signal is running.
 * Without either signal an unsettled result reads as failure — correct for a
 * finished run, and the bug that painted running subagents red ✗ in parallel
 * and chain mode.
 */
export type TaskStatus = "running" | "failed" | "success";

export function taskStatus(result: SingleResult, callIsPartial = false): TaskStatus {
	if (result.exitCode === -1) return "running";
	if (isDefinitiveFailure(result)) return "failed";
	if (callIsPartial && !result.completedNormally) return "running";
	return isFailedResult(result) ? "failed" : "success";
}

/**
 * Header state for a multi-task run: `running` while any task is unsettled,
 * `success` when a finished run has no failures, `failed` only once finished
 * with at least one failure. A running fleet must never read as failure.
 */
export function runStatus(
	results: readonly SingleResult[],
	callIsPartial = false,
): { status: TaskStatus; successCount: number } {
	const statuses = results.map((r) => taskStatus(r, callIsPartial));
	const successCount = statuses.filter((s) => s === "success").length;
	if (statuses.some((s) => s === "running")) return { status: "running", successCount };
	return { status: successCount === results.length ? "success" : "failed", successCount };
}

/**
 * In-flight progress line for a parallel run. Counts through `taskStatus` so a
 * live partial counts as running: the inline version compared against
 * `exitCode === -1` on results whose sentinel had already been overwritten by
 * the first partial emission, so two working subagents read as
 * "0/2 done, 0 running" — neither done nor running.
 */
export function parallelProgress(results: readonly SingleResult[]): string {
	const running = results.filter((r) => taskStatus(r) === "running").length;
	return `Parallel: ${results.length - running}/${results.length} done, ${running} running...`;
}

/** Single source of truth pairing a status with its theme color and glyph. */
const STATUS_GLYPH: Record<TaskStatus, [color: string, glyph: string]> = {
	running: ["warning", "⏳"],
	failed: ["error", "✗"],
	success: ["success", "✓"],
};

function statusIcon(theme: { fg(color: any, text: string): string }, status: TaskStatus): string {
	const [color, glyph] = STATUS_GLYPH[status];
	return theme.fg(color, glyph);
}

const STDERR_TAIL_CHARS = 2000;

function getResultOutput(result: SingleResult): string {
	// Budget-exhausted and stall-killed runs report the reason AND everything
	// captured so far.
	let output: string;
	if (result.stopReason === "turn-budget-exhausted" || result.stopReason === "stall-timeout") {
		const partial = getFinalOutput(result.messages);
		const reason = result.errorMessage || "Run was killed";
		output = partial ? `${reason}\n\nPartial output:\n${partial}` : reason;
	} else if (isFailedResult(result)) {
		// A crashed child's cause is only in stderr: keep its tail next to the error.
		const stderrTail = result.stderr.trim().slice(-STDERR_TAIL_CHARS);
		output = result.errorMessage && stderrTail
			? `${result.errorMessage}\n\nChild stderr (tail):\n${stderrTail}`
			: result.errorMessage || stderrTail || getFinalOutput(result.messages) || "(no output)";
	} else {
		output = getFinalOutput(result.messages) || "(no output)";
	}
	return withSessionNote(result, output);
}

/**
 * Pointer to the child's persistent pi session (ADR-0011), appended to every
 * returned result text — the parent can reference it (`delegate({action:
 * "sessions"})` lists them all) or hand the path to another subagent (e.g. a
 * reviewer resuming what a worker actually did). Omitted for ephemeral runs.
 */
function withSessionNote(result: SingleResult, text: string): string {
	return result.sessionFile ? `${text}\n\nSubagent session: ${result.sessionFile}` : text;
}

function truncateParallelOutput(output: string): string {
	const byteLength = Buffer.byteLength(output, "utf8");
	if (byteLength <= PER_TASK_OUTPUT_CAP) return output;

	let truncated = output.slice(0, PER_TASK_OUTPUT_CAP);
	while (Buffer.byteLength(truncated, "utf8") > PER_TASK_OUTPUT_CAP) {
		truncated = truncated.slice(0, -1);
	}
	return `${truncated}\n\n[Output truncated: ${byteLength - Buffer.byteLength(truncated, "utf8")} bytes omitted.]`;
}

type DisplayItem = { type: "text"; text: string } | { type: "toolCall"; name: string; args: Record<string, any> };

function getDisplayItems(messages: Message[]): DisplayItem[] {
	const items: DisplayItem[] = [];
	for (const msg of messages) {
		if (msg.role === "assistant") {
			for (const part of msg.content) {
				if (part.type === "text") items.push({ type: "text", text: part.text });
				else if (part.type === "toolCall") items.push({ type: "toolCall", name: part.name, args: part.arguments });
			}
		}
	}
	return items;
}

/**
 * File paths a subagent wrote or edited, from assistant toolCall parts of the
 * write/edit builtins (same file_path/path arg shapes formatToolCall handles).
 * Skips non-string/empty values; dedupes preserving first-seen order.
 */
export function collectTouchedFiles(messages: Message[]): string[] {
	const files: string[] = [];
	const seen = new Set<string>();
	for (const msg of messages) {
		if (msg.role !== "assistant") continue;
		for (const part of msg.content) {
			if (part.type !== "toolCall" || (part.name !== "write" && part.name !== "edit")) continue;
			const args = part.arguments as Record<string, unknown> | undefined;
			const raw = (args?.file_path || args?.path) as string | undefined;
			if (typeof raw !== "string" || raw === "" || seen.has(raw)) continue;
			seen.add(raw);
			files.push(raw);
		}
	}
	return files;
}

/** One-line "Files touched: ..." summary; capped at `cap` paths (default 10). */
export function formatTouchedFiles(files: string[], cap = 10): string {
	if (files.length === 0) return "";
	const shown = files.slice(0, cap);
	let text = `Files touched: ${shown.join(", ")}`;
	if (files.length > cap) text += `, … and ${files.length - cap} more`;
	return text;
}

async function writePromptToTempFile(agentName: string, prompt: string): Promise<{ dir: string; filePath: string }> {
	const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-orchestrator-"));
	const safeName = agentName.replace(/[^\w.-]+/g, "_");
	const filePath = path.join(tmpDir, `prompt-${safeName}.md`);
	try {
		await withFileMutationQueue(filePath, async () => {
			await fs.promises.writeFile(filePath, prompt, { encoding: "utf-8", mode: 0o600 });
		});
		return { dir: tmpDir, filePath };
	} catch (error) {
		try { await fs.promises.rm(tmpDir, { recursive: true, force: true }); } catch { /* preserve the original failure */ }
		throw error;
	}
}

// ── Resolving the pi executable (Windows-safe) ──────────────────────────────

let piInvocation: { command: string; argsPrefix: string[] } | undefined;

const pathExt = process.platform === "win32" ? (process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";") : [""];

function resolvePiInvocation(): { command: string; argsPrefix: string[] } {
	if (piInvocation) return piInvocation;

	// Prefer spawning our own JS entry script with the current runtime
	const currentScript = process.argv[1];
	const isBunVirtualScript = currentScript?.startsWith("/$bunfs/root/");
	const looksLikeBinary = /\.(exe|cmd|bat|ps1)$/i.test(currentScript ?? "");
	if (currentScript && !isBunVirtualScript && !looksLikeBinary && fs.existsSync(currentScript)) {
		piInvocation = { command: process.execPath, argsPrefix: [currentScript] };
		return piInvocation;
	}

	const execName = path.basename(process.execPath).toLowerCase();
	const isGenericRuntime = /^(node|bun)(\.exe)?$/.test(execName);
	if (!isGenericRuntime) {
		// pi runs as a compiled binary; spawn ourselves directly
		piInvocation = { command: process.execPath, argsPrefix: [] };
		return piInvocation;
	}

	// Generic runtime without a usable script path → search PATH for pi
	const isWin = process.platform === "win32";
	const pathExt = isWin ? (process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";") : [""];
	const dirs = (process.env.PATH || "").split(isWin ? ";" : ":").filter(Boolean);
	for (const dir of dirs) {
		for (const ext of pathExt) {
			const candidate = path.join(dir, `pi${ext.toLowerCase()}`);
			try {
				fs.accessSync(candidate, fs.constants.X_OK);
				if (/\.(cmd|bat)$/i.test(candidate)) {
					// Node refuses to spawn .cmd without a shell; route through cmd.exe
					piInvocation = { command: path.join(process.env.SystemRoot || "C:\\Windows", "System32", "cmd.exe"), argsPrefix: ["/d", "/s", "/c", candidate] };
				} else {
					piInvocation = { command: candidate, argsPrefix: [] };
				}
				return piInvocation;
			} catch {
				/* keep looking */
			}
		}
	}

	piInvocation = { command: "pi", argsPrefix: [] };
	return piInvocation;
}

// ── Child spawn policy (ADR-0008, ADR-0017) ────────────────────────────────

/**
 * Expand blocked matchers to concrete tool names against the parent's tool
 * registry (ADR-0008): every matcher — exact, glob, or ext:<id> — is resolved
 * via toolMatchesAnyMatcher (same case-insensitive semantics as the ADR-0007
 * gate), and each matching tool's name is collected once, in first-seen order.
 * The names feed pi's `--exclude-tools` comma list. Matchers that expand to
 * nothing are skipped silently — the interception gate (ADR-0007) still
 * enforces them child-side.
 */
export function expandBlockedToolsToNames(
	matchers: string[],
	tools: Array<{ name: string; sourceInfo?: unknown }>,
): string[] {
	const names: string[] = [];
	const seen = new Set<string>();
	for (const tool of tools) {
		if (!toolMatchesAnyMatcher(tool, matchers)) continue;
		if (seen.has(tool.name)) continue;
		seen.add(tool.name);
		names.push(tool.name);
	}
	return names;
}

/**
 * Matchers passable verbatim to pi's `--exclude-tools` (ADR-0017). pi >= 1.0.4
 * documents the flag's matching (verified in the 1.0.4 binary): entries are
 * exact names (case-SENSITIVE Set membership) or patterns where `*` matches
 * any characters; every other regex-ish character is escaped literal, so `?`
 * is NOT a wildcard. `ext:<id>` matches extension ids, which the flag never
 * sees — excluded here and resolved parent-side instead. On older pi the
 * patterns match nothing and the ADR-0007 gate enforces child-side (fail-soft,
 * the pre-ADR-0008 behavior).
 */
export function passThroughMatchers(matchers: string[]): string[] {
	return matchers.filter((m) => !m.startsWith("ext:") && !m.includes("?"));
}

/**
 * The `--exclude-tools` comma list for a child spawn (ADR-0017): pi-accepted
 * matchers (exact, `*` glob) passed through verbatim PLUS the parent-side
 * expansion (expandBlockedToolsToNames). The pass-through lets the CHILD's own
 * registry do the filtering — covering tools the parent cannot see (e.g. loaded
 * by a per-task cwd's project extensions), which the gate previously backstopped
 * alone. The expansion is retained because it resolves case-insensitively to
 * registry-case names (pi's flag matching is case-sensitive) and is the only
 * way to express `ext:<id>` and `?` matchers. Deduped case-SENSITIVELY (pi's
 * flag matching is case-sensitive, so two spellings of one matcher block both;
 * duplicates are harmless — pi stores names in a Set), pass-through entries
 * first, first-seen order otherwise.
 */
export function resolveChildExcludeTools(
	matchers: string[],
	tools: Array<{ name: string; sourceInfo?: unknown }>,
): string[] {
	const result: string[] = [];
	const seen = new Set<string>();
	for (const entry of [...passThroughMatchers(matchers), ...expandBlockedToolsToNames(matchers, tools)]) {
		if (seen.has(entry)) continue;
		seen.add(entry);
		result.push(entry);
	}
	return result;
}

/**
 * Pure builder for the child pi process arguments (RPC mode). Spawn-time flags
 * only — the caller appends `--append-system-prompt` after the prompt temp file
 * is written. Flag semantics per pi's usage docs: `--exclude-tools` is a single
 * comma-separated denylist accepting exact names and `*` patterns (ADR-0017);
 * `--no-extensions` disables extension discovery and `-e` re-adds specific
 * extension sources (repeatable). Extension loading is derived from the
 * `extensions` list: non-empty ⇒ `--no-extensions` plus one `-e` per entry
 * (selective loading), empty ⇒ no extension flags at all (children inherit
 * every discovered extension, ADR-0005/0008).
 */
export function buildChildSpawnArgs(opts: {
	model?: string;
	/** Deterministic session id (stableSessionId) forwarded via pi's
	 *  `--session-id`; ONLY used for ephemeral children (persistSessions off,
	 *  where the in-memory SessionManager id stabilizes the prompt_cache_key).
	 *  Persistent sub-sessions get a unique id per run — a shared id across
	 *  concurrent same-agent spawns would point two writers at one file. */
	sessionId?: string;
	/** Only set when the child inherits dispatch config (agent frontmatter has
	 *  no model — same rule as before this extraction). */
	thinkingLevel?: ThinkingLevel;
	tools?: string[];
	/** Extension sources (orchestrator.json `childExtensions`) loaded via pi's
	 *  repeatable `-e` flag; non-empty also implies `--no-extensions`. */
	extensions: string[];
	/** Tool names and `*` patterns unregistered at spawn via `--exclude-tools`
	 *  (ADR-0008, ADR-0017) — already resolved from matchers via
	 *  resolveChildExcludeTools. */
	excludeTools: string[];
	/** Persistent sub-session (ADR-0011): omit `--no-session` so the child's
	 *  transcript survives; pi creates the file lazily on first message. */
	persistSessions?: boolean;
	/** Directory for the persistent session (the parent's session dir, so
	 *  sub-sessions of a session live in one place). Omitted → pi's default
	 *  per-cwd sessions dir. */
	sessionDir?: string;
}): string[] {
	const args: string[] = ["--mode", "rpc"];
	if (opts.model) args.push("--model", opts.model);
	if (opts.thinkingLevel) args.push("--thinking", opts.thinkingLevel);
	if (opts.tools && opts.tools.length > 0) args.push("--tools", opts.tools.join(","));
	if (opts.extensions.length > 0) {
		args.push("--no-extensions");
		for (const ext of opts.extensions) args.push("-e", ext);
	}
	if (opts.excludeTools.length > 0) args.push("--exclude-tools", opts.excludeTools.join(","));
	if (opts.persistSessions) {
		if (opts.sessionDir) args.push("--session-dir", opts.sessionDir);
	} else {
		args.push("--no-session");
		if (opts.sessionId) args.push("--session-id", opts.sessionId);
	}
	return args;
}

/**
 * Deterministic session id per (agent, model): stabilizes the OpenAI-compat
 * `prompt_cache_key` / session-affinity routing key across child spawns — pi
 * derives prompt_cache_key from the session id, so without this each spawn
 * lands on a random shard. Anthropic-native caching is content-prefix based
 * and unaffected. Format conforms to pi's assertValidSessionId
 * (/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/ — hex slug satisfies it).
 */
export function stableSessionId(agentName: string, model: string | undefined): string {
	return createHash("sha1")
		.update(`orchestrator:${agentName}:${model ?? "default"}`)
		.digest("hex")
		.slice(0, 32);
}

// ── Sub-session discovery (ADR-0011) ─────────────────────────────────────

export interface SessionHeader {
	id?: string;
	timestamp?: string;
	cwd?: string;
	parentSession?: string;
}

/**
 * Parse a session file's first line (the `session` header, session-format
 * v3). Returns null for anything that is not a parseable session header.
 */
export function parseSessionHeader(line: string): SessionHeader | null {
	try {
		const parsed = JSON.parse(line);
		if (parsed && typeof parsed === "object" && parsed.type === "session") return parsed as SessionHeader;
	} catch {
		/* not JSON */
	}
	return null;
}

/**
 * Read just the first line of a session file without loading the whole file
 * (child sessions can grow large). Returns null on any read/parse failure.
 */
export function readSessionHeader(filePath: string): SessionHeader | null {
	let fd: number | undefined;
	try {
		fd = fs.openSync(filePath, "r");
		const buffer = Buffer.alloc(4096);
		const bytesRead = fs.readSync(fd, buffer, 0, buffer.length, 0);
		const firstLine = buffer.toString("utf8", 0, bytesRead).split("\n")[0];
		return parseSessionHeader(firstLine);
	} catch {
		return null;
	} finally {
		if (fd !== undefined)
			try {
				fs.closeSync(fd);
			} catch {
				/* ignore */
			}
	}
}

export interface SubSessionInfo {
	id?: string;
	timestamp?: string;
	file: string;
}

/**
 * Find the sub-sessions of a parent session: every session file in `dir`
 * whose header records `parentSession === parentSessionFile` (the link pi
 * writes when the parent sends RPC `new_session {parentSession}` — session
 * format v3). State-based like everything here: derived from disk, so it
 * survives parent restarts and covers runs from previous parent sessions
 * too. Sorted newest-first; files that vanish mid-scan are skipped.
 */
export function scanSubSessions(dir: string, parentSessionFile: string): SubSessionInfo[] {
	let names: string[];
	try {
		names = fs.readdirSync(dir);
	} catch {
		return [];
	}
	const found: SubSessionInfo[] = [];
	for (const name of names) {
		if (!name.endsWith(".jsonl")) continue;
		const filePath = path.join(dir, name);
		const header = readSessionHeader(filePath);
		if (header?.parentSession === parentSessionFile) {
			found.push({ id: header.id, timestamp: header.timestamp, file: filePath });
		}
	}
	return found.sort((a, b) => (b.timestamp ?? "").localeCompare(a.timestamp ?? ""));
}

// ── Running one subagent ────────────────────────────────────────────────────

type OnUpdateCallback = (partial: AgentToolResult<SubagentDetails>) => void;

interface DispatchDefaults {
	model?: string;
	/** The dispatching parent's live session thinking level. Inherited only by
	 *  model-less agents without their own explicit level (see resolveThinkingLevel). */
	thinkingLevel?: ThinkingLevel;
}

/**
 * Effective thinking level for one subagent dispatch. Explicit beats
 * inherited: an agent's `thinking` (frontmatter, or a builtinFleet config
 * entry stamped onto builtin agents at discovery) applies regardless of a
 * pinned model. Without one, the parent's live session level is inherited
 * only by model-less agents (dispatch-config inheritance, unchanged);
 * otherwise pi's per-model default applies. Unsupported model/level combos
 * pass through to pi, which errors or clamps (no orchestrator-side
 * validation of provider capabilities).
 */
export function resolveThinkingLevel(
	agent: Pick<AgentConfig, "model" | "thinking">,
	dispatchDefaults: Pick<DispatchDefaults, "thinkingLevel">,
): ThinkingLevel | undefined {
	return agent.thinking ?? (agent.model ? undefined : dispatchDefaults.thinkingLevel);
}

/**
 * One subagent run (ADR-0014): the whole child lifecycle for a single task.
 * Options object — the runner is injectable (DelegateDeps.runAgent) so tests
 * can drive dispatch without spawning real pi processes.
 */
export interface RunSingleAgentOptions {
	defaultCwd: string;
	dispatchDefaults: DispatchDefaults;
	agents: AgentConfig[];
	agentName: string;
	task: string;
	maxTurns: number;
	stallTimeoutMs: number;
	blockedTools: string[];
	extensions: string[];
	/** Parent's pre-policy system prompt to append (config
	 *  `forwardParentPrompt`); undefined disables the append. */
	parentPrompt: string | undefined;
	/** Parent-side tool list for expanding blockedTools to concrete names at
	 *  spawn time (tools may register after registration — resolved fresh per
	 *  spawn). */
	getAllTools: () => Array<{ name: string; sourceInfo?: unknown }>;
	cwd: string | undefined;
	step: number | undefined;
	/** Lifecycle signal owned by the live-session root, not the tool call. */
	signal: AbortSignal | undefined;
	onUpdate: OnUpdateCallback | undefined;
	makeDetails: (results: SingleResult[]) => SubagentDetails;
	onProgress?: (progress: {
		turns: number;
		toolTurns: number;
		contextTokens: number;
		inputTokens: number;
		outputTokens: number;
	}) => void;
	/** Internal launch seam; tests still use real spawn, stdio and cleanup. */
	invocation?: { command: string; argsPrefix: string[] };
	/** Sub-session policy (ADR-0011): whether the child keeps a persistent pi
	 *  session and which parent session file to link it to. */
	sessionOpts: { persist: boolean; parentSessionFile?: string | undefined };
	/** Continue this finished sub-session (its `Subagent session:` path) instead
	 *  of starting a new one: the child loads it via RPC `switch_session` and the
	 *  task arrives as the orchestrator's reply. Validated by the caller. */
	resumeSession?: string;
	/** Called with the child kill handle (SIGTERM + SIGKILL escalation) the
	 *  moment the process exists — the run watcher's cancel/abort path. */
	registerKill?: (kill: () => void) => void;
	/** Budget checkpoint (ADR-0023): called once when the Worker finishes turn
	 *  floor(80% of its budget), again after each extend. Omit to disable. */
	onBudgetCheckpoint?: (checkpoint: BudgetCheckpoint) => void;
	/** Called with the live run's extend handle the moment the process exists. */
	registerExtend?: (extend: (turns: number) => ExtendOutcome) => void;
}

/** What the orchestrator sees at a budget checkpoint (ADR-0023). */
export interface BudgetCheckpoint {
	turns: number;
	budget: number;
	limit: number;
	elapsedMs: number;
	recentTools: Array<{ name: string; args: Record<string, string> }>;
	recentText: string;
}

export type ExtendOutcome = { ok: true; budget: number; limit: number } | { ok: false; error: string };

/** Cut each argument to a short preview so a heredoc cannot flood the notice. */
function shortArgs(args: unknown): Record<string, string> {
	const out: Record<string, string> = {};
	if (!args || typeof args !== "object") return out;
	for (const [key, value] of Object.entries(args)) {
		const text = typeof value === "string" ? value : JSON.stringify(value) ?? String(value);
		out[key] = truncateWithEllipsis(text, CHECKPOINT_ARG_CHARS);
	}
	return out;
}

export type RunAgent = (options: RunSingleAgentOptions) => Promise<SingleResult>;

export async function runSingleAgent(opts: RunSingleAgentOptions): Promise<SingleResult> {
	const {
		defaultCwd,
		dispatchDefaults,
		agents,
		agentName,
		task,
		maxTurns,
		stallTimeoutMs,
		blockedTools,
		extensions,
		parentPrompt,
		getAllTools,
		cwd,
		step,
		signal,
		onUpdate,
		makeDetails,
		onProgress,
		sessionOpts,
		registerKill,
		resumeSession,
		onBudgetCheckpoint,
		registerExtend,
	} = opts;
	const agent = agents.find((a) => a.name === agentName);

	if (!agent) {
		const available = agents.map((a) => `"${a.name}"`).join(", ") || "none";
		return {
			agent: agentName,
			agentSource: "unknown",
			task,
			exitCode: 1,
			completedNormally: false,
			messages: [],
			stderr: `Unknown agent: "${agentName}". Available agents: ${available}. Call delegate({action: "list"}) for fleet details.`,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0, toolTurns: 0 },
			step,
		};
	}

	const model = agent.model ?? dispatchDefaults.model;
	// ADR-0011: persistent sub-sessions are file-per-run — a deterministic id
	// shared across concurrent same-agent spawns would point two writers at
	// one JSONL, so the stable cache-shard id is only used for ephemeral runs.
	// A resumed run always writes back into the session it continues.
	const persistSessions = sessionOpts.persist || !!resumeSession;
	const sessionDir = sessionOpts.parentSessionFile ? path.dirname(sessionOpts.parentSessionFile) : undefined;
	const args = buildChildSpawnArgs({
		model,
		sessionId: persistSessions ? undefined : stableSessionId(agent.name, model),
		thinkingLevel: resolveThinkingLevel(agent, dispatchDefaults),
		tools: agent.tools,
		extensions,
		// Always-on unregistration (ADR-0008, ADR-0017): pi-accepted matchers
		// (exact, * glob) pass through to --exclude-tools verbatim so the CHILD's
		// registry is filtered (covers tools the parent cannot see); ext:<id> and
		// ? matchers resolve parent-side; the interception gate
		// (PI_ORCHESTRATOR_BLOCKED_TOOLS env) stays as backstop for tools a
		// divergent child loads that neither path covers.
		excludeTools: resolveChildExcludeTools(blockedTools, getAllTools()),
		persistSessions,
		sessionDir,
	});

	let tmpPromptDir: string | null = null;
	let tmpPromptPath: string | null = null;
	let tmpParentPromptDir: string | null = null;
	let parentPromptFilePath: string | undefined;
	let toolBlockDir: string | undefined;

	const currentResult: SingleResult = {
		agent: agentName,
		agentSource: agent.source,
		task,
		exitCode: 0,
		completedNormally: false,
		messages: [],
		stderr: "",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0, toolTurns: 0 },
		model,
		step,
	};


	const emitUpdate = () => {
		try {
			onProgress?.({
				turns: currentResult.usage.turns,
				toolTurns: currentResult.usage.toolTurns,
				contextTokens: currentResult.usage.contextTokens,
				inputTokens: currentResult.usage.input,
				outputTokens: currentResult.usage.output,
			});
		} catch { /* Observers cannot own the child lifecycle. */ }
		try {
			onUpdate?.({
				content: [{ type: "text", text: getFinalOutput(currentResult.messages) || "(running...)" }],
				// Publish the shared "running" sentinel instead of the initial
				// exitCode 0: an unsettled result with a real-looking exit code is
				// what made running tasks render red ✗ in parallel/chain, and made the
				// parallel progress line count them as neither done nor running.
				// Spread, because `currentResult` keeps being mutated until settle.
				details: makeDetails([{ ...currentResult, exitCode: -1 }]),
			});
		} catch { /* A UI callback must not strand the child. */ }
	};
	const abortResult = () => {
		currentResult.completedNormally = false;
		currentResult.stopReason = "aborted";
		currentResult.errorMessage = "Subagent was aborted";
		currentResult.exitCode = 1;
		return currentResult;
	};

	try {
		if (signal?.aborted) return abortResult();
		// System prompt + tool-policy hint (ADR-0007): the child must know
		// blocked tools fail before it tries them. An empty prompt with no
		// blocked tools writes nothing (empty-trim guard).
		// Every child gets the report-verdict contract, custom agents included.
		const sysPrompt = [
			agent.systemPrompt.trim(),
			VERDICT_INSTRUCTION,
			blockedTools.length
				? `# Tool policy\nThese tools are blocked by orchestrator policy and will fail if called: ${blockedTools.join(", ")}. Accomplish the task with the remaining tools.`
				: "",
		].filter(Boolean).join("\n\n");
		if (sysPrompt.trim()) {
			const tmp = await writePromptToTempFile(agent.name, sysPrompt);
			tmpPromptDir = tmp.dir;
			tmpPromptPath = tmp.filePath;
			args.push("--append-system-prompt", tmpPromptPath);
		}

		if (signal?.aborted) return abortResult();

		// Parent prompt forwarding (config `forwardParentPrompt`): written to
		// its own temp file and passed to the child via
		// PI_ORCHESTRATOR_PARENT_PROMPT_FILE; the CHILD-side before_agent_start
		// hook (installChildParentPrompt in index.ts) appends it at the END of
		// the system prompt — after project_context/skills/cwd — so the stable
		// shared prefix (base prompt, context, skills, cwd) is maximized for
		// provider prompt-cache hits. The child-side hook also delta-strips
		// segments the child already receives verbatim (project_context, cwd)
		// from the forwarded copy — see stripDuplicatedParentSegments.
		if (parentPrompt?.trim()) {
			const tmp = await writePromptToTempFile(`${agent.name}-parent`, parentPrompt);
			tmpParentPromptDir = tmp.dir;
			parentPromptFilePath = tmp.filePath;
		}

		if (signal?.aborted) return abortResult();

		// The child's gate blocks every tool once this file exists (ADR-0024).
		toolBlockDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-orchestrator-block-"));
		const toolBlockFile = path.join(toolBlockDir, "block");
		let toolsBlocked = false;

		let wasAborted = false;
		let settled = false;
		let budgetWarned = false;
		// Budget checkpoint (ADR-0023): `budget` grows with extend, never past `limit`.
		let budget = maxTurns;
		const limit = maxTurns * BUDGET_LIMIT_FACTOR;
		const checkpointFor = (value: number) => onBudgetCheckpoint ? Math.floor(value * BUDGET_CHECKPOINT_SHARE) : 0;
		let checkpointAt = checkpointFor(budget);
		const startedAt = Date.now();
		const recentTools: BudgetCheckpoint["recentTools"] = [];
		let recentText = "";

		// Stall watchdog (ADR-0006): a child stalled mid-turn emits no events,
		// so the turn budget never fires. Any stdout line resets lastEventAt;
		// silence past stallTimeoutMs is hard-killed like budget exhaustion.
		let watchdogActive = true;
		let lastEventAt = Date.now();
		let stallTimer: NodeJS.Timeout | undefined;
		const stopStallWatchdog = () => {
			if (watchdogActive) {
				watchdogActive = false;
				if (stallTimer) clearInterval(stallTimer);
			}
		};

		const exitCode = await new Promise<number>((resolveExit) => {
			const invocation = opts.invocation ?? resolvePiInvocation();
			const proc = spawn(invocation.command, [...invocation.argsPrefix, ...args], {
				cwd: cwd ?? defaultCwd,
				shell: false,
				windowsHide: true,
				// stdin MUST be a held-open pipe: RPC mode reads JSON commands
				// from stdin (the prompt is sent below) and does NOT wait for
				// EOF, so unlike json -p print mode there is no deadlock.
				// Orphan detection is heartbeat-based (see installChildWatchdog).
				stdio: ["pipe", "pipe", "pipe"],
				env: {
					...process.env,
					PI_ORCHESTRATOR_CHILD: "1",
					PI_ORCHESTRATOR_BLOCKED_TOOLS: blockedTools.join(","),
					PI_ORCHESTRATOR_TOOL_BLOCK_FILE: toolBlockFile,
					// Only set when parent-prompt forwarding produced a file
					// (config forwardParentPrompt; see installChildParentPrompt
					// in index.ts).
					...(parentPromptFilePath ? { PI_ORCHESTRATOR_PARENT_PROMPT_FILE: parentPromptFilePath } : {}),
				},
			});
			// Swallow EPIPE: the child may die before/while we write a command.
			proc.stdin?.on("error", () => {});
			let closed = false;
			let killing = false;
			let escalationTimer: NodeJS.Timeout | undefined;
			/** Idempotent SIGTERM, then SIGKILL after the documented 3s grace. */
			const killChild = () => {
				if (closed || killing) return;
				killing = true;
				stopStallWatchdog();
				try { proc.kill("SIGTERM"); } catch { /* already gone */ }
				escalationTimer = setTimeout(() => {
					try { proc.kill("SIGKILL"); } catch { /* already gone */ }
				}, 3000);
				escalationTimer.unref();
			};
			const cancelChild = () => {
				if (closed) return;
				wasAborted = true;
				abortResult();
				rpcWaiters.flush();
				killChild();
			};

			// Interval body references killChild, so the timer starts inside
			// the executor. Cleared by stopStallWatchdog() on every terminal
			// path (settle, budget kill, stall kill, abort, close/error).
			stallTimer = setInterval(() => {
				if (!watchdogActive || settled || wasAborted) return;
				if (Date.now() - lastEventAt <= stallTimeoutMs) return;
				stopStallWatchdog();
				currentResult.stopReason = "stall-timeout";
				currentResult.errorMessage =
					`Stall timeout: no output for ${Math.round(stallTimeoutMs / 1000)}s ` +
					`(killed after ${currentResult.usage.turns} turns). Captured output up to this point is preserved.`;
				currentResult.completedNormally = false;
				killChild();
			}, Math.max(1, Math.min(stallTimeoutMs, STALL_CHECK_INTERVAL_MS)));
			stallTimer.unref?.();

			// Awaited RPC commands (sub-session setup): id-matched waiters, fed
			// from processLine and unblocked en masse by close/error.
			const rpcWaiters = createRpcWaiters((obj) => sendRpc(proc, obj), RPC_SETUP_TIMEOUT_MS);

			const processLine = (line: string) => {
				// Every stdout line counts as activity — response lines, message
				// deltas, tool events, even unparseable noise (ADR-0006).
				lastEventAt = Date.now();
				if (!line.trim()) return;
				let event: any;
				try {
					event = JSON.parse(line);
				} catch {
					return;
				}

				if (!event || typeof event !== "object") return;

				// Command responses (rpc.md): the prompt was rejected before
				// acceptance → fail the run. Failures AFTER acceptance arrive
				// through the normal event stream instead.
				if (event.type === "response") {
					// Awaited session-setup commands (get_state / new_session)
					// settle their waiter here; unknown ids are ignored.
					rpcWaiters.deliver(event);
					if (event.id === "init" && event.success === false) {
						stopStallWatchdog();
						currentResult.stopReason = "error";
						currentResult.errorMessage = `RPC prompt rejected: ${event.error || "unknown error"}`;
						killChild();
					}
					return;
				}

				// Headless fail-closed (ADR-0005): dialog methods (select/
				// confirm/input/editor) block until answered — with no user
				// watching they would hang the child forever. Cancel them.
				// Fire-and-forget methods (notify, setWidget, ...) need no reply.
				if (event.type === "extension_ui_request" && event.id) {
					if (event.method === "select" || event.method === "confirm" || event.method === "input" || event.method === "editor") {
						sendRpc(proc, { type: "extension_ui_response", id: event.id, cancelled: true });
					}
					return;
				}

				if (event.type === "message_end" && event.message) {
					const msg = event.message as Message;
					// Collect every conversation message (assistant / user /
					// toolResult). RPC mode has no tool_result_end event.
					currentResult.messages.push(msg);

					if (msg.role === "assistant") {
						for (const part of msg.content ?? []) {
							if (part.type === "toolCall") recentTools.push({ name: part.name, args: shortArgs(part.arguments) });
							if (part.type === "text" && part.text.trim()) recentText = part.text.trim().slice(-CHECKPOINT_TEXT_CHARS);
						}
						recentTools.splice(0, Math.max(0, recentTools.length - CHECKPOINT_TOOL_CALLS));
						const call = [...(msg.content ?? [])].reverse().find((part) => part.type === "toolCall");
						const usage = msg.usage;
						if (usage) {
							currentResult.usage.input += usage.input || 0;
							currentResult.usage.output += usage.output || 0;
							currentResult.usage.cacheRead += usage.cacheRead || 0;
							currentResult.usage.cacheWrite += usage.cacheWrite || 0;
							currentResult.usage.cost += usage.cost?.total || 0;
							currentResult.usage.contextTokens = usage.totalTokens || 0;
						}
						if (!currentResult.model && msg.model) currentResult.model = msg.model;
						// Terminal reasons set by the stall/budget killers must
						// win over buffered stdout events arriving after the kill
						// (first killer wins; a trailing message_end must not
						// overwrite "stall-timeout"/"turn-budget-exhausted").
						if (
							msg.stopReason &&
							currentResult.stopReason !== "turn-budget-exhausted" &&
							currentResult.stopReason !== "stall-timeout" &&
							!killing
						) {
							currentResult.stopReason = msg.stopReason;
						}
						if (msg.errorMessage) currentResult.errorMessage = msg.errorMessage;
					}
					emitUpdate();
				}

				// One assistant turn = one turn_end with an assistant message.
				if (event.type === "turn_end" && event.message?.role === "assistant" && !settled) {
					currentResult.usage.turns++;
					if (isToolTurn(event.message as Message, event.toolResults)) {
						currentResult.usage.toolTurns++;
					}

					// Budget checkpoint (ADR-0023): the orchestrator may extend
					// before the wrap-up; doing nothing keeps ADR-0006 as is.
					if (checkpointAt > 0 && currentResult.usage.turns === checkpointAt && !budgetWarned) {
						checkpointAt = 0;
						try {
							onBudgetCheckpoint?.({
								turns: currentResult.usage.turns, budget, limit,
								elapsedMs: Date.now() - startedAt,
								recentTools: [...recentTools],
								recentText,
							});
						} catch { /* A notice observer cannot own the child lifecycle. */ }
					}
					// Turn budget (ADR-0006, ADR-0024): wrap-up message at the
					// budget (once), then no more tools, then the hard kill.
					if (currentResult.usage.turns >= budget && !budgetWarned) {
						budgetWarned = true;
						// Tolerate rejection (e.g. agent not streaming anymore).
						sendRpc(proc, {
							type: "steer",
							message:
								`Your turn budget of ${budget} turns is used up. Stop now: finish only what would be broken otherwise, ` +
								`and write your final report. Say what is done and what is not. After ${TOOL_BLOCK_GRACE} more turns no tool works.`,
						});
					}
					if (currentResult.usage.turns >= budget + TOOL_BLOCK_GRACE && !toolsBlocked) {
						toolsBlocked = true;
						try { fs.writeFileSync(toolBlockFile, ""); } catch { /* The hard kill still applies. */ }
					}
					// A turn without tools is the report: let it settle.
					const reported = !isToolTurn(event.message as Message, event.toolResults);
					if (currentResult.usage.turns >= budget + HARD_KILL_GRACE + (reported ? 1 : 0)) {
						stopStallWatchdog();
						// First killer wins: buffered turn_end lines after a
						// stall kill must not relabel the run as budget-exhausted.
						// (The stall side is already guarded: budget kill calls
						// stopStallWatchdog() first, so the stall timer no-ops.)
						if (!killing) {
							currentResult.stopReason = "turn-budget-exhausted";
							currentResult.errorMessage =
								`Turn budget exhausted: hard-killed at turn ${currentResult.usage.turns} ` +
								`(wrap-up at turn ${budget}, tools blocked at turn ${budget + TOOL_BLOCK_GRACE}, hard limit ${budget + HARD_KILL_GRACE}). ` +
								`Captured output up to this turn is preserved.`;
							currentResult.completedNormally = false;
						}
						killChild();
					}
					emitUpdate();
				}

				// RPC mode never exits on its own: settled means done. Success
				// is state-based (this event), not exit-code-based. Kill the
				// child — the exit code is informational only.
				if (event.type === "agent_settled" && !settled) {
					settled = true;
					stopStallWatchdog();
					if (!killing && !wasAborted) {
						currentResult.completedNormally = true;
					}
					killChild();
				}
			};

			attachJsonlReader(proc.stdout!, processLine);

			proc.stderr.on("data", (data) => {
				currentResult.stderr += data.toString();
			});

			proc.on("close", (code, childSignal) => {
				closed = true;
				stopStallWatchdog();
				if (escalationTimer) clearTimeout(escalationTimer);
				signal?.removeEventListener("abort", cancelChild);
				rpcWaiters.flush();
				if (!settled && !currentResult.errorMessage) {
					currentResult.errorMessage = `pi child closed before agent_settled (code ${code}, signal ${childSignal})`;
				}
				resolveExit(code ?? (currentResult.completedNormally ? 0 : 1));
			});

			proc.on("error", (err: unknown) => {
				const detail = (err as Error)?.message ?? String(err);
				const code = (err as { code?: string })?.code;
				currentResult.completedNormally = false;
				currentResult.errorMessage ||= `pi child process error${code ? ` (${code})` : ""}: ${detail}`;
				currentResult.stderr += currentResult.stderr ? NL + detail : detail;
				rpcWaiters.flush();
				// Even failed spawn emits close. Wait for real process/pipe cleanup.
				killChild();
			});

			signal?.addEventListener("abort", cancelChild, { once: true });
			if (signal?.aborted) cancelChild();
			try {
				registerKill?.(cancelChild);
			} catch {
				// A broken owner hook must not strand an already spawned child.
				cancelChild();
			}
			try {
				registerExtend?.((turns) => {
					if (closed || settled || killing || wasAborted) return { ok: false, error: RUN_FINISHED };
					if (budgetWarned) return { ok: false, error: `The wrap-up message was already sent at turn ${budget}. Let it report, then resume it.` };
					if (!Number.isSafeInteger(turns) || turns < 1) return { ok: false, error: "turns must be a positive integer." };
					if (budget >= limit) return { ok: false, error: `The turn budget is already at its limit of ${limit} turns.` };
					budget = Math.min(limit, budget + turns);
					const next = checkpointFor(budget);
					checkpointAt = next > currentResult.usage.turns ? next : 0;
					return { ok: true, budget, limit };
				});
			} catch { /* Extending is optional; the budget still applies. */ }

			// Sub-session setup (ADR-0011), best-effort and strictly ordered
			// before the prompt: pi materializes the session file lazily on the
			// first message, so issuing `new_session {parentSession}` here links
			// the session the prompt lands in (parentSession lands in the v3
			// header) and the abandoned startup session never touches disk.
			// Failures/timeouts/cancellations skip the link; they never fail the
			// run. No awaits in the executor itself — the sync executor must not
			// become an async one.
			const setupSubSession = async (): Promise<void> => {
				try {
					if (closed || killing) return;
					const before = await rpcWaiters.command({ type: "get_state" }, "sess-before");
					if (closed || killing) return;
					if (before?.data?.sessionFile) {
						currentResult.sessionId = before.data.sessionId;
						currentResult.sessionFile = before.data.sessionFile;
					}
					if (sessionOpts.parentSessionFile) {
						const resp = await rpcWaiters.command(
							{ type: "new_session", parentSession: sessionOpts.parentSessionFile },
							"sess-link",
						);
						if (closed || killing) return;
						if (resp?.success && resp.data?.cancelled === false) {
							const after = await rpcWaiters.command({ type: "get_state" }, "sess-after");
							if (closed || killing) return;
							if (after?.data?.sessionFile) {
								currentResult.sessionId = after.data.sessionId;
								currentResult.sessionFile = after.data.sessionFile;
							}
						}
					}
					sendRpc(proc, {
						type: "set_session_name",
						name: `orch: ${agent.name} — ${truncateWithEllipsis(task.replace(/\s+/g, " "), MAX_TASK_SUMMARY_CHARS)}`,
					});
				} catch {
					/* best-effort: a dead child or malformed response just skips the link */
				}
			};

			// Resume (unlike setup) is not best-effort: answering a Worker in a
			// fresh, empty session would silently lose the context it asked in.
			const resumeSubSession = async (): Promise<boolean> => {
				try {
					const resp = await rpcWaiters.command({ type: "switch_session", sessionPath: resumeSession }, "sess-resume");
					if (closed || killing) return false;
					if (!resp?.success || resp.data?.cancelled !== false) {
						currentResult.stopReason = "error";
						currentResult.errorMessage = `Could not resume ${resumeSession}: ${resp?.error || (resp?.data?.cancelled ? "an extension cancelled the switch" : "no response")}`;
						killChild();
						return false;
					}
					currentResult.sessionFile = resumeSession;
					const state = await rpcWaiters.command({ type: "get_state" }, "sess-after");
					if (state?.data?.sessionId) currentResult.sessionId = state.data.sessionId;
					return true;
				} catch {
					return !closed && !killing;
				}
			};

			const sessionSetup = resumeSession ? resumeSubSession() : persistSessions ? setupSubSession().then(() => true) : Promise.resolve(true);
			sessionSetup.then((ready) => {
				// Kick off the task once the session is linked. Sending via stdin
				// is why stdin is a pipe; a rejected prompt is failed via the
				// "init" response above.
				if (!ready || closed || killing || signal?.aborted) return;
				const message = resumeSession
					? `Reply from the orchestrator: ${task}\n\nYou have a new budget of ${budget} turns, and your tools work again.`
					: `Task: ${task}`;
				sendRpc(proc, { id: "init", type: "prompt", message });
			});
		});

		currentResult.exitCode = exitCode;
		if (wasAborted) return abortResult();
		return currentResult;
	} catch (err) {
		if (signal?.aborted) return abortResult();
		currentResult.exitCode = 1;
		currentResult.errorMessage = (err as Error)?.message ?? String(err);
		return currentResult;
	} finally {
		if (tmpPromptPath)
			try {
				fs.unlinkSync(tmpPromptPath);
			} catch {
				/* ignore */
			}
		if (tmpPromptDir)
			try {
				fs.rmdirSync(tmpPromptDir);
			} catch {
				/* ignore */
			}
		if (parentPromptFilePath)
			try {
				fs.unlinkSync(parentPromptFilePath);
			} catch {
				/* ignore */
			}
		if (tmpParentPromptDir)
			try {
				fs.rmdirSync(tmpParentPromptDir);
			} catch {
				/* ignore */
			}
		if (toolBlockDir)
			try {
				fs.rmSync(toolBlockDir, { recursive: true, force: true });
			} catch {
				/* ignore */
			}
	}
}

// ── Tool schema ─────────────────────────────────────────────────────────────

/**
 * Agent-name schema shared by single mode, tasks[], and chain[]. When the
 * fleet is non-empty, the names are published as a JSON-Schema `enum` so the
 * model picks from real names instead of inventing plausible ones (the
 * every-first-turn mangle: free-form string + prose roles ⇒ hallucinated
 * agent names). Empty fleet falls back to free-form, and the enum reflects
 * the fleet at registration time — the always-fresh truth lives in the
 * `list` action and the unknown-agent error.
 */
export function agentNameParam(description: string, fleetNames: string[]) {
	return Type.String({
		description: fleetNames.length > 0 ? `${description} Valid names: ${fleetNames.join(", ")}.` : description,
		...(fleetNames.length > 0 ? { enum: fleetNames } : {}),
	});
}

/**
 * Parameter schema for one fleet state. Rebuilt per registration so the
 * `enum` on every agent-name field lists the agents discovered at extension
 * load (builtin + user + project for the session cwd).
 */
export function buildDelegateParams(fleetNames: string[], asyncDefault: boolean = true) {
	return Type.Object({
		action: Type.Optional(
			Type.String({
				enum: ["list", "sessions", "cancel", "retry-delivery", "extend"],
				description:
					"Discovery/control actions: {action: 'list'} returns the current fleet; {action: 'sessions'} lists this session's persistent subagent sub-sessions; {action: 'cancel', runId} stops one queued/running run; {action: 'retry-delivery', runId} explicitly resubmits a retained Result (may duplicate a delayed message, never reruns the Worker); {action: 'extend', runId, turns} raises a running Worker's turn budget after a budget notice. Use these instead of polling.",
			}),
		),
		runId: Type.Optional(Type.Number({ description: "Run id (required for cancel, retry-delivery and extend)" })),
		turns: Type.Optional(Type.Number({ description: "Extra turns to add (extend only)" })),
		async: Type.Optional(
			Type.Boolean({
				description: asyncDefault
					? "Async dispatch (default true): the call returns an acceptance immediately and the settled result is delivered into the conversation automatically. Pass false to block until the final result (quick lookups). Chain mode is always blocking."
					: "Async dispatch (default false — dispatches block until the final result, which the tool call returns directly). Pass true to fire-and-forget: the call returns an acceptance immediately and the settled result is delivered into the conversation automatically. Chain mode is always blocking.",
			}),
		),
		agent: Type.Optional(agentNameParam("Agent name (single mode)", fleetNames)),
		task: Type.Optional(Type.String({ description: "Task to delegate (single mode)" })),
		tasks: Type.Optional(
			Type.Array(
				Type.Object({
					agent: agentNameParam("Name of the agent to invoke", fleetNames),
					task: Type.String({ description: "Task to delegate to the agent" }),
					cwd: Type.Optional(Type.String({ description: "Working directory for the agent process" })),
				}),
				{ description: "Parallel mode: array of {agent, task}. Max 8." },
			),
		),
		chain: Type.Optional(
			Type.Array(
				Type.Object({
					agent: agentNameParam("Agent name for this step", fleetNames),
					task: Type.String({ description: "Task; {previous} inserts the prior step's output" }),
					cwd: Type.Optional(Type.String({ description: "Working directory" })),
				}),
				{ description: "Chain mode: sequential steps; {previous} in task inserts prior output" },
			),
		),
		cwd: Type.Optional(Type.String({ description: "Working directory (single mode)" })),
		resume: Type.Optional(Type.String({ description: "Single mode only: a finished subagent's `Subagent session:` path. The agent continues that session with its context intact, and `task` is your reply (the answer to its `question`, or what unblocks it)." })),
	});
}

// ── Registration ──────────────────────────────────────────────────────────

/** Custom-message type for async run deliveries (ADR-0014). */
const RUN_RESULT_MESSAGE_TYPE = "orchestrator-run-result";
/** Custom-message type for budget checkpoint notices (ADR-0023). */
const BUDGET_NOTICE_MESSAGE_TYPE = "orchestrator-budget-notice";

/** Model-facing text of a budget notice: progress evidence plus the choice. */
function budgetNoticeText(runId: number, agent: string, c: BudgetCheckpoint): string {
	const minutes = Math.round(c.elapsedMs / 60_000);
	const tools = c.recentTools.map((call) => {
		const args = Object.entries(call.args).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(" ");
		return `- ${call.name}${args ? ` ${args}` : ""}`;
	});
	return [
		`Run ${runId} — ${agent} is at turn ${c.turns} of ${c.budget} (${minutes} min).`,
		`Recent tool calls:\n${tools.join("\n") || "- (none)"}`,
		`Latest text:\n${c.recentText || "(none)"}`,
		`To let it finish, call {action: "extend", runId: ${runId}, turns: <n>} (limit ${c.limit} turns). ` +
			`To let it wrap up at turn ${c.budget}, do nothing.`,
	].join("\n\n");
}

/**
 * Append the touched-files line (derived from the run's own messages) to
 * returned/delivered text — \n\n-joined, omitted entirely when nothing touched.
 */
function withTouchedFiles(text: string, messages: Message[]): string {
	const files = formatTouchedFiles(collectTouchedFiles(messages));
	return files ? `${text}\n\n${files}` : text;
}

/** Status line for one delivered run (async result push, ADR-0014). */
function deliveryText(delivery: RunDelivery): string {
	const r = delivery.result;
	const failed = isFailedResult(r);
	const header = delivery.cancelled
		? `✗ Run ${delivery.runId} — ${delivery.agent} — cancelled`
		: failed
			? `✗ Run ${delivery.runId} — ${delivery.agent} — failed${r.stopReason ? ` (${r.stopReason})` : ""}`
			: `✓ Run ${delivery.runId} — ${delivery.agent} — completed${verdictSuffix(resultVerdict(r))}`;
	// getResultOutput already carries the session note and, for a cancelled
	// run, the reason; add neither twice.
	const body = delivery.cancelled
		? getResultOutput(r)
		: failed
			? `Agent ${r.stopReason || "failed"}: ${getResultOutput(r)}`
			: withSessionNote(r, getFinalOutput(r.messages) || "(no output)");
	return `${header}\n\n${withTouchedFiles(body, r.messages)}`;
}

export interface DelegateDeps {
	getAgents: () => AgentConfig[];
	getDispatchDefaults: (ctx: any) => DispatchDefaults;
	getCwd: () => string;
	getSignal: () => AbortSignal | undefined;
	/** Async result deliveries auto-resume the orchestrator when idle (ADR-0014).
	 *  Required - without it a settled run's push is silently dropped. */
	onIdle: () => void;
	/** Optional presentation observer; never owns run state. */
	onFleetChange?: () => void;
	/** The detailed live widget is independently optional; Results are never hidden. */
	getShowFleetWidget?: () => boolean;
	/** The child runner. Defaults to the real runSingleAgent; tests inject a
	 *  fake here to drive dispatch without spawning pi processes. */
	runAgent?: RunAgent;
	/** Current orchestrator state for the fleet widget label (ADR-0003):
	 *  `engaged` while the gate forces delegation, `auto` when it does not.
	 *  Required — a defaulted label would put the widget back to guessing, and
	 *  a guessed label is exactly the lie this reports. */
	getOrchestratorMode: () => OrchestratorMode;
	/** Default turn budget from orchestrator.json `maxTurns` (ADR-0006);
	 *  per-agent frontmatter `maxTurns` overrides this. Falls back to 50. */
	getMaxTurns?: () => number;
	/** Stall timeout in ms from orchestrator.json `stallTimeoutMs` (ADR-0006).
	 *  Falls back to 10 minutes. */
	getStallTimeoutMs?: () => number;
	/** Shared parent-session admission limits, read on dispatch/slot release. */
	getMaxConcurrency?: () => number;
	getMaxQueuedRuns?: () => number;
	/** Tool matchers blocked in every subagent (ADR-0007), from orchestrator.json
	 *  `childBlockedTools`. Falls back to none (gate not installed child-side). */
	getChildBlockedTools?: () => string[];
	/** Extension sources (orchestrator.json `childExtensions`) loaded in every
	 *  child via pi's repeatable `-e` flag; non-empty also spawns children with
	 *  `--no-extensions` (ADR-0008). Falls back to inherit-all. */
	getChildExtensions?: () => string[];
	/** Whether to append the parent's system prompt to every subagent's
	 *  system prompt (orchestrator.json `forwardParentPrompt`). Falls back
	 *  to false (no forwarding). */
	getForwardParentPrompt?: () => boolean;
	/** The parent's pre-policy system prompt, captured per turn by the
	 *  before_agent_start hook. Undefined until captured (or in child mode). */
	getParentPrompt?: () => string | undefined;
	/** Persistent sub-sessions (orchestrator.jsonc `childSessions`, ADR-0011).
	 *  Falls back to true (sessions on). */
	getChildSessions?: () => boolean;
	/** Budget checkpoint notices for async runs (orchestrator.jsonc
	 *  `budgetCheckpoint`, ADR-0023). Falls back to true. */
	getBudgetCheckpoint?: () => boolean;
	/** Default dispatch mode (orchestrator.jsonc `async`, ADR-0016). true
	 *  (default): a dispatch without an explicit `async` parameter returns an
	 *  acceptance immediately; false: it blocks until the final result. The
	 *  per-call `async` parameter always overrides this; chains are always
	 *  blocking regardless. */
	getAsyncDefault?: () => boolean;
	/** The parent's own session file (ctx.sessionManager.getSessionFile()) —
	 *  recorded in each child's header via RPC `new_session {parentSession}`
	 *  and used to place child sessions in the parent's session dir.
	 *  Undefined when the parent runs ephemeral (--no-session). */
	getParentSessionFile?: (ctx: any) => string | undefined;
}

/**
 * One-line entry for the `list` action's fleet report.
 */
function formatAgentListing(a: AgentConfig): string {
	const attrs = [
		a.source,
		a.tools ? `tools: ${a.tools.join(", ")}` : "full tools",
		a.model ? `model: ${a.model}` : undefined,
		a.maxTurns ? `maxTurns: ${a.maxTurns}` : undefined,
	].filter(Boolean);
	return `- **${a.name}** (${attrs.join(", ")}): ${a.description}`;
}

/**
 * Mode-invariant delegate usage guidance, contributed as the tool's
 * `promptGuidelines` so pi injects it into the system prompt's <rules>
 * section whenever `delegate` is active — i.e. in BOTH AUTO and engaged mode
 * (ADR-0018). This is what makes AUTO mode reach for the tool without a
 * delegation policy; engaged-only content (allow-list, fleet, the file-work
 * mandate) stays in the policy.
 *
 * No config-derived text: the dispatch default is stated by the tool
 * description and the `async` parameter schema (ADR-0016), so the guidance
 * here is a pure function of nothing and the <rules> section is byte-stable
 * across config changes — it adds no prompt-cache-invalidating variance and
 * restates neither site. Exported for unit tests.
 */
export function buildDelegatePromptGuidelines(): string[] {
	return [
		"Reach for `delegate` when work is broad, context-heavy, parallelizable, or benefits from an isolated context.",
		"Choose the mode that fits the work: `{agent, task}` for a single job, `tasks[]` for independent parallel work, `chain[]` with the `{previous}` placeholder for dependent steps (always blocking).",
		"Delegate task prompts must be self-contained: the subagent cannot see this conversation — include paths, constraints, and the exact expected output.",
		"Report subagent results to the user in your own words — never paste raw subagent output.",
		"Delegation is one level deep: subagents cannot delegate further.",
		"Each subagent report opens with `done`, `question` or `blocked`: check a `done` claim before relying on it, settle a `question` yourself or ask the user, and answer `blocked` by unblocking it, re-planning, or reporting the evidence. To answer a `question` or unblock a `blocked`, pass its session path as `resume` with your reply as `task`, so the same agent continues with its context.",
		"When a task is ambiguous, clarify with the user before dispatching.",
		"A budget notice means a running subagent nears its turn limit. Extend it when its recent calls show progress (edits, test runs, commits); ignore the notice when it repeats itself or only reads. Decide yourself without asking the user.",
	];
}

export function registerDelegateTool(pi: any, deps: DelegateDeps): void {
	// The fleet enum lives in the schema, not just the prose: the model
	// generates against the tool schema, so listing real names there is what
	// stops the first-call hallucinated-agent mangle (prose policy text alone
	// lost that fight in practice — see the saifymatteo first-turn failures).
	// It reflects the fleet at registration time; the `list` action below is
	// the always-fresh truth.
	const fleetNames = deps.getAgents().map((a) => a.name);
	// Schema/description-level default (ADR-0016): snapshot at registration.
	// The execute path re-reads deps.getAsyncDefault() per call so a config
	// change mid-session takes effect without re-registration.
	const asyncDefault = deps.getAsyncDefault?.() ?? true;
	const runAgentCall: RunAgent = deps.runAgent ?? runSingleAgent;

	let sessionContext: any;
	let sessionEpoch = 0;
	/** Sessions a live resumed run is writing; a second resume would be a second writer. */
	const resuming = new Set<string>();
	function resultMessage(delivery: RunDelivery) {
		return {
			customType: RUN_RESULT_MESSAGE_TYPE,
			content: [{ type: "text" as const, text: deliveryText(delivery) }],
			display: true,
			details: {
				mode: "single" as const, results: [delivery.result], runId: delivery.runId,
				deliveryId: delivery.deliveryId, cancelled: delivery.cancelled,
			} satisfies SubagentDetails,
		};
	}
	const watcher = createRunWatcher({
		canDeliver: () => sessionContext?.isIdle?.() === true,
		deliver: (delivery) => {
			if (typeof pi.sendMessage !== "function") throw new Error("Host Result sender unavailable.");
			const returned = pi.sendMessage(resultMessage(delivery), { triggerTurn: true, deliverAs: "followUp" });
			scheduleReceiptCheck(sessionContext);
			return returned;
		},
		onIdle: () => deps.onIdle(),
		onChange: () => {
			try { deps.onFleetChange?.(); } catch { /* Optional UI cannot break the widget or owner. */ }
			if (sessionContext) {
				if (deps.getShowFleetWidget?.() === false) clearFleetWidget(sessionContext.ui);
				else updateFleetWidget(sessionContext, deps.getAgents().map((a) => a.name), deps.getOrchestratorMode(), watcher.snapshot());
			}
		},
		now: () => Date.now(),
		limits: () => ({ maxConcurrency: deps.getMaxConcurrency?.() ?? 4, maxQueuedRuns: deps.getMaxQueuedRuns?.() ?? 32 }),
	});
	activeWatcher = watcher;

	/** Push a budget notice (ADR-0023): a steer lands while the orchestrator is
	 *  busy; triggerTurn wakes it when idle. Failures leave ADR-0006 in charge. */
	function sendBudgetNotice(runId: number, agent: string, checkpoint: BudgetCheckpoint): void {
		try {
			pi.sendMessage?.({
				customType: BUDGET_NOTICE_MESSAGE_TYPE,
				content: [{ type: "text" as const, text: budgetNoticeText(runId, agent, checkpoint) }],
				display: true,
				details: { runId, agent, turns: checkpoint.turns, budget: checkpoint.budget },
			}, { triggerTurn: true, deliverAs: "steer" });
		} catch { /* No notice: the wrap-up still runs at the budget. */ }
	}

	/** Session files named in this parent's own delegate Results (async pushes and
	 *  blocking tool results). The proof for `resume`: the sub-session header link
	 *  (ADR-0011) is best-effort and missing on many real Worker sessions. */
	function ownSubSessions(ctx: any): Set<string> {
		const files = new Set<string>();
		try {
			for (const entry of ctx?.sessionManager?.getBranch?.() ?? []) {
				const results = (entry?.details ?? entry?.message?.details)?.results;
				if (Array.isArray(results)) for (const r of results) if (typeof r?.sessionFile === "string") files.add(path.resolve(r.sessionFile));
			}
		} catch { /* no branch: nothing is provably ours */ }
		return files;
	}

	function confirmReceipts(ctx: any): void {
		const ids = new Set<string>();
		try {
			const entries = ctx?.sessionManager?.getBranch?.() ?? [];
			for (const entry of entries) {
				if (entry.type === "custom_message" && entry.customType === RUN_RESULT_MESSAGE_TYPE && typeof entry.details?.deliveryId === "string") {
					ids.add(entry.details.deliveryId);
				}
			}
		} catch { /* no positive receipt: retain the Result */ }
		watcher.confirmDeliveries(ids);
	}
	function scheduleReceiptCheck(ctx: any): void {
		const epoch = sessionEpoch;
		// message_end extension hooks precede append. A later host boundary or
		// this one-shot check may confirm insertion; absence never triggers resend.
		setImmediate(() => { if (epoch === sessionEpoch) confirmReceipts(ctx); });
	}
	// Synchronous discovery: the consumer receives a session-bound producer, not a second registry.
	pi.events?.on("async-work:providers:v1", (request: any) => {
		const ctx = sessionContext;
		const file = ctx?.sessionManager?.getSessionFile?.();
		if (!ctx || request?.sessionFile !== file || typeof request.add !== "function") return;
		const epoch = sessionEpoch;
		request.add({
			source: "agent",
			claim(ids: number[], owner: string) {
				if (epoch !== sessionEpoch) throw new Error("Agent provider belongs to a stale session.");
				const lease = watcher.claim(ids, owner);
				return {
					result: lease.result.then((outcomes) => {
						if (epoch !== sessionEpoch) throw new Error("Agent lease belongs to a stale session.");
						return outcomes.map((outcome) => ({
							source: "agent", id: outcome.runId, content: deliveryText(outcome),
							details: resultMessage(outcome).details,
						}));
					}),
					commit: lease.commit, release: lease.release,
				};
			},
		});
	});
	pi.on?.("agent_before_settle", (event: any, ctx: any) => {
		sessionContext = ctx;
		confirmReceipts(ctx);
		if (event.outcome !== "completed") return;
		const drafts = watcher.offer().map((delivery) => ({ type: "custom_message", ...resultMessage(delivery) }));
		if (drafts.length) return { entries: [...event.entries, ...drafts], continue: true };
	});
	pi.on?.("agent_settled", (_event: any, ctx: any) => {
		const epoch = sessionEpoch;
		// Notification-only hook: wait until the host has finished its lifecycle.
		setImmediate(() => {
			if (epoch !== sessionEpoch) return;
			confirmReceipts(ctx);
			// A later boundary handler may have replaced our offered drafts. Only
			// after final settlement/receipt inspection are missing offers eligible again.
			watcher.finishBoundary();
			watcher.flush();
		});
	});
	// A manual compaction ends without agent_settled, and its hooks run before the
	// host is idle. Look again until it is.
	function flushWhenIdle(epoch: number): void {
		if (epoch !== sessionEpoch) return;
		if (sessionContext?.isIdle?.() === true) return watcher.flush();
		setTimeout(() => flushWhenIdle(epoch), 100).unref?.();
	}
	for (const event of ["session_compact", "session_compact_failed"]) {
		pi.on?.(event, (event: any) => {
			if (event.reason !== "manual") return;
			const epoch = sessionEpoch;
			setImmediate(() => flushWhenIdle(epoch));
		});
	}
	for (const event of ["message_end", "turn_end", "agent_settled"]) {
		pi.on?.(event, (_event: any, ctx: any) => scheduleReceiptCheck(ctx));
	}
	pi.on?.("session_start", (_event: any, ctx: any) => {
		sessionEpoch++;
		watcher.abortAll();
		sessionContext = ctx;
	});
	pi.on?.("session_shutdown", () => {
		sessionEpoch++;
		watcher.abortAll();
		sessionContext = undefined;
	});

	// Collapsed cap for a delivered run-result push: one visual line, overflow
	// cut at terminal width with the same dim hint compact-tools/bg-bash use.
	const MAX_RUN_RESULT_LINES = 1;

	function capRunResultLines(text: string, maxLines: number, width: number, theme: any): readonly string[] {
		const lines = new Text(text, 0, 0).render(width);
		if (lines.length <= maxLines) return lines;
		const hidden = lines.length - maxLines;
		const hint = theme.fg("dim", ` … (+${hidden} more line${hidden === 1 ? "" : "s"})`);
		const kept = lines.slice(0, maxLines);
		const last = kept[kept.length - 1].replace(/\s+$/, "");
		const avail = Math.max(0, width - visibleWidth(hint));
		kept[kept.length - 1] = avail > 0 ? truncateToWidth(last, avail, "") + hint : truncateToWidth(last, width, "…");
		return kept;
	}

	// Stateful rendered row for a delivered async run result (ADR-0014), mirroring
	// bg-bash's BgResultRow: flush single-line collapsed view with the cap hint,
	// click-to-expand via handleMouse (same event contract tool rows use), and
	// setExpanded for ctrl+o (app.tools.expand) which the host message component
	// forwards. Purple customMessageBg keeps it visually distinct from synchronous
	// delegate tool rows.
	class RunResultRow {
		protected expanded: boolean;
		private cachedWidth?: number;
		private cachedLines?: readonly string[];
		protected message: any;
		protected theme: any;

		constructor(message: any, theme: any, expanded = false) {
			this.message = message;
			this.theme = theme;
			this.expanded = expanded;
		}

		setExpanded(expanded: boolean): void {
			if (this.expanded !== expanded) {
				this.expanded = expanded;
				this.cachedLines = undefined;
			}
		}

		invalidate(): void {
			this.cachedLines = undefined;
		}

		handleMouse(event: { type?: string; button?: string }): { handled: boolean } | undefined {
			if (event.type !== "click" || event.button !== "left") return undefined;
			this.setExpanded(!this.expanded);
			return { handled: true };
		}

		render(width: number): readonly string[] {
			if (this.cachedLines === undefined || this.cachedWidth !== width) {
				const theme = this.theme;
				const details = (this.message?.details ?? {}) as SubagentDetails;
				const r = details.results?.[0];
				const fullText =
					Array.isArray(this.message?.content) && this.message.content[0]?.type === "text"
						? this.message.content[0].text
						: "(run result)";
				const status = r ? taskStatus(r, false) : "failed";
				const failed = details.cancelled === true || status === "failed";
				const icon = theme.fg(failed ? "error" : "success", failed ? "✗" : "✓");
				const statusLabel = details.cancelled
					? "cancelled"
					: status === "failed"
						? `failed${r?.stopReason ? ` (${r.stopReason})` : ""}`
						: `completed${verdictSuffix(r ? resultVerdict(r) : undefined)}`;
				const header =
					`${icon} ${theme.fg("toolTitle", theme.bold(`Run ${details.runId ?? "?"} — ${r?.agent ?? "?"}`))}` +
					theme.fg("dim", ` · ${statusLabel}`);

				if (!this.expanded) {
					this.cachedLines = capRunResultLines(header, MAX_RUN_RESULT_LINES, width, theme);
				} else {
					const lines = [header, ""];
					// Task block: the same instruction the delegate tool carried, whole
					// — dimmed so it reads as context, not agent output.
					if (r?.task) lines.push(theme.fg("muted", "Task:"), theme.fg("dim", r.task), "");
					// Skip the delivery header line (starts with ✓/✗) — the row header
					// already carries that. The agent's message is plain text (reads as
					// a message); bookkeeping lines are dimmed so metadata and content
					// are distinguishable at a glance. Blank line before the first
					// metadata line separates content from bookkeeping.
					let metaStarted = false;
					for (const line of fullText.split("\n")) {
						const trimmed = line.trim();
						if (!trimmed || trimmed.startsWith("✓") || trimmed.startsWith("✗")) continue;
						const isMeta =
							trimmed.startsWith("Files touched:") ||
							trimmed.startsWith("Subagent session:") ||
							trimmed.startsWith("[Output truncated:") ||
							trimmed === CANCELLED_BY_ORCHESTRATOR || trimmed === STOPPED_BY_USER;
						if (isMeta && !metaStarted) {
							lines.push("");
							metaStarted = true;
						}
						lines.push(isMeta ? theme.fg("dim", line) : line);
					}
					this.cachedLines = new Text(lines.join("\n"), 0, 0).render(width);
				}
				this.cachedWidth = width;
			}
			return this.cachedLines;
		}
	}

	// Transcript rendering for delivered run results (ADR-0014): a bg-bash-style
	// push view on the purple customMessage background — collapsed = single capped
	// ✓/✗ status line, click or ctrl+o expands to the full delivered text (same
	// content the model sees). Box adds the outputPad left/right padding tinted
	// purple plus one padding line above and below. RunResultRow owns its own
	// expanded state for clicks; the host forwards ctrl+o via setExpanded.
	pi.registerMessageRenderer?.(RUN_RESULT_MESSAGE_TYPE, (message: any, options: any, theme: any) => {
		const box = new Box(options?.outputPad, 1, (t: string) => theme.bg("customMessageBg", t));
		box.addChild(new RunResultRow(message, theme, options?.expanded === true));
		return box;
	});

	// Budget notice row (ADR-0023): one collapsed line; click or ctrl+o shows the
	// full text the model sees.
	class BudgetNoticeRow extends RunResultRow {
		render(width: number): readonly string[] {
			const d = this.message?.details ?? {};
			const theme = this.theme;
			const header = `${theme.fg("warning", "⏳")} ${theme.fg("toolTitle", theme.bold(`Run ${d.runId ?? "?"} nearing budget (${d.turns ?? "?"}/${d.budget ?? "?"})`))}` +
				theme.fg("dim", ` · ${d.agent ?? "?"}`);
			if (!this.expanded) return capRunResultLines(header, MAX_RUN_RESULT_LINES, width, theme);
			const text = this.message?.content?.[0]?.text ?? "";
			return new Text(`${header}\n\n${text}`, 0, 0).render(width);
		}
	}
	pi.registerMessageRenderer?.(BUDGET_NOTICE_MESSAGE_TYPE, (message: any, options: any, theme: any) => {
		const box = new Box(options?.outputPad, 1, (t: string) => theme.bg("customMessageBg", t));
		box.addChild(new BudgetNoticeRow(message, theme, options?.expanded === true));
		return box;
	});

	// ESC ends only the orchestrator's turn (ADR-0024). A blocking call stops its
	// own runs through its tool-call signal; async runs go on and still report.
	pi.on?.("agent_end", (_event: any, ctx: any) => scheduleReceiptCheck(ctx));

	pi.registerTool({
		name: "delegate",
		label: "Delegate",
		// Model-facing description: dispatch behaviour and the no-poll guardrail
		// only. Modes, actions, and escape hatches live in the parameter schema
		// (single source of truth); "delegate is the way to do work" lives in the
		// engaged-mode policy text (src/policy.ts) — restating it here would be
		// false in AUTO mode.
		description:
			"Delegate work to a fleet subagent with an isolated context and full tools. " +
			(asyncDefault
				? "Dispatch is async by default: the call returns an acceptance (run id) immediately and each settled result is delivered into this conversation automatically — end your turn or keep working after dispatch. "
				: "Dispatch blocks by default (orchestrator.jsonc async: false): the call returns the subagent's final result directly. ") +
			"Agent names are exact fleet names — when unsure, list first. " +
			"Each dispatch returns a Subagent session path (the subagent's persistent pi transcript) you can hand to another subagent for a deeper look.",
		promptGuidelines: buildDelegatePromptGuidelines(),
		parameters: buildDelegateParams(fleetNames, asyncDefault),

		async execute(_toolCallId: string, params: any, signal: AbortSignal | undefined, onUpdate: any, ctx: any) {
			sessionContext = ctx;
			confirmReceipts(ctx);
			const agents = deps.getAgents();
			const details = (mode: "single" | "parallel" | "chain", results: SingleResult[] = []): SubagentDetails => ({ mode, results });
			const error = (text: string, mode: "single" | "parallel" | "chain" = "single", results: SingleResult[] = []) => ({
				content: [{ type: "text", text }], details: details(mode, results), isError: true,
			});
			if (params?.action === "list") return {
				content: [{ type: "text", text: `Fleet (agents available via delegate):\n${agents.map(formatAgentListing).join("\n") || "(fleet is empty — no agents discovered)"}` }],
				details: details("single"),
			};
			if (params?.action === "sessions") {
				const parent = deps.getParentSessionFile?.(ctx);
				if (!parent) return { content: [{ type: "text", text: "Sub-session listing unavailable: the parent session is ephemeral (no session file)." }], details: details("single") };
				const subs = scanSubSessions(path.dirname(parent), parent);
				const listing = subs.map((s) => `- ${s.timestamp ?? "(unknown time)"}  ${s.id ?? "(no id)"}\n  ${s.file}`).join("\n") || "(no sub-sessions recorded yet — they appear after a subagent's first message)";
				return { content: [{ type: "text", text: `Sub-sessions of this session (persistent subagent transcripts):\n${listing}` }], details: details("single") };
			}
			if (params?.action === "cancel" || params?.action === "retry-delivery") {
				if (!Number.isSafeInteger(params.runId) || params.runId < 1) return error(`${params.action} requires {action: "${params.action}", runId: <number>}. Run ids are in the acceptance and in each Result header.`);
				const out = params.action === "cancel" ? watcher.cancel(params.runId) : watcher.retryDelivery(params.runId);
				if (out.ok === false) return error(`${params.action} failed: ${out.error}`);
				return {
					content: [{ type: "text", text: params.action === "cancel"
						? `Run ${params.runId} cancelled. Its final state is delivered when execution cleanup finishes (or returned directly for a blocking run).`
						: `Result for run ${params.runId} explicitly resubmitted. A delayed previous submission may also arrive; both have the same delivery identity. The Worker was not rerun.` }],
					details: details("single"),
				};
			}
			if (params?.action === "extend") {
				if (!Number.isSafeInteger(params.runId) || params.runId < 1 || !Number.isSafeInteger(params.turns) || params.turns < 1) {
					return error('extend requires {action: "extend", runId: <number>, turns: <number>}, both positive integers. The run id is in the budget notice.');
				}
				const out = watcher.extend(params.runId, params.turns);
				if (out.ok === false) return error(`extend failed: ${out.error}`);
				return {
					content: [{ type: "text", text: `Run ${params.runId} budget is now ${out.budget} turns (limit ${out.limit}). A new notice comes near the new budget.` }],
					details: details("single"),
				};
			}
			if (params?.action) return error(`Unknown action: ${params.action}.`);

			const hasChain = Array.isArray(params?.chain) && params.chain.length > 0;
			const hasTasks = Array.isArray(params?.tasks) && params.tasks.length > 0;
			const hasSingle = typeof params?.agent === "string" && typeof params?.task === "string" && !!params.agent && !!params.task;
			if (Number(hasChain) + Number(hasTasks) + Number(hasSingle) !== 1) return error('Invalid parameters: provide exactly one of {agent+task}, {tasks[]}, {chain[]} — or {action: "list"}.');
			const mode = hasChain ? "chain" : hasTasks ? "parallel" : "single";
			if (hasChain && params.async === true) return error("Chain dispatch is always blocking: {previous} substitution needs each prior result. Drop async or pass async: false.", "chain");
			if (hasTasks && params.tasks.length > MAX_PARALLEL_TASKS) return error(`Too many parallel tasks (${params.tasks.length}). Max is ${MAX_PARALLEL_TASKS}.`, "parallel");
			const tasks: Array<{ agent: string; task: string; cwd?: string }> = hasChain ? params.chain : hasTasks ? params.tasks : [{ agent: params.agent, task: params.task, cwd: params.cwd }];
			if (tasks.some((t) => !t || typeof t.agent !== "string" || typeof t.task !== "string" || !t.agent || !t.task || (t.cwd !== undefined && typeof t.cwd !== "string"))) return error("Each task requires nonempty agent and task strings, and an optional string cwd.", mode);
			const unknown = [...new Set(tasks.map((t) => t.agent))].filter((name) => !agents.some((a) => a.name === name));
			if (unknown.length) return error(`Unknown agent(s): ${unknown.join(", ")}. Available: ${agents.map((a) => a.name).join(", ") || "none"}`, mode);
			const resumeSession = typeof params.resume === "string" && params.resume.trim() ? path.resolve(params.resume.trim()) : undefined;
			if (params.resume !== undefined && !resumeSession) return error("resume must be a nonempty session path.", mode);
			if (resumeSession) {
				if (!hasSingle) return error("resume works in single mode only: {agent, task, resume}.", mode);
				// Only this parent's own sub-sessions: a Result on this branch named it.
				if (!ownSubSessions(ctx).has(resumeSession)) return error(`Cannot resume ${resumeSession}: not a sub-session of this session. Use the \`Subagent session:\` path from one of this session's Results.`);
				if (resuming.has(resumeSession)) return error(`Cannot resume ${resumeSession}: another run is already continuing it. Wait for its Result.`);
			}
			const asyncMode = !hasChain && (params.async ?? deps.getAsyncDefault?.() ?? true);
			const toolSignal = asyncMode ? undefined : signal ?? deps.getSignal();
			if (toolSignal?.aborted) return error("Delegation aborted before admission.", mode);
			const epoch = sessionEpoch;
			const ownRuns: number[] = [];
			const abort = () => watcher.abort(ownRuns);
			const dispatchDefaults = deps.getDispatchDefaults(ctx);
			const extensions = deps.getChildExtensions?.() ?? [];
			const parentPrompt = deps.getForwardParentPrompt?.() ? deps.getParentPrompt?.() : undefined;
			const makeInput = (task: typeof tasks[number], index: number, partial: OnUpdateCallback | undefined): RunWatcherStartInput => {
				const runId = nextFleetRunId();
				ownRuns.push(runId);
				const agent = agents.find((a) => a.name === task.agent)!;
				return {
					runId, agent: task.agent, task: task.task, mode,
					widgetKey: fleetKey(runId, mode, index), pushResult: !!asyncMode,
					start: ({ signal: ownedSignal, registerKill, registerExtend, onProgress }) => runAgentCall({
						defaultCwd: deps.getCwd(), dispatchDefaults, agents,
						agentName: task.agent, task: task.task,
						maxTurns: agent.maxTurns ?? deps.getMaxTurns?.() ?? DEFAULT_MAX_TURNS,
						stallTimeoutMs: deps.getStallTimeoutMs?.() ?? DEFAULT_STALL_TIMEOUT_MS,
						blockedTools: [...new Set([...(deps.getChildBlockedTools?.() ?? []), ...(agent.blockTools ?? [])])],
						extensions, parentPrompt, getAllTools: () => pi.getAllTools(),
						cwd: task.cwd, step: hasChain ? index + 1 : undefined,
						signal: ownedSignal, registerKill, onProgress, onUpdate: partial,
						makeDetails: (results) => details(mode, results),
						sessionOpts: { persist: deps.getChildSessions?.() ?? true, parentSessionFile: deps.getParentSessionFile?.(ctx) },
						resumeSession,
						// Notices only for async runs: a blocking caller waits inside
						// the tool call and cannot answer (ADR-0023).
						...(asyncMode && (deps.getBudgetCheckpoint?.() ?? true)
							? { registerExtend, onBudgetCheckpoint: (checkpoint: BudgetCheckpoint) => sendBudgetNotice(runId, task.agent, checkpoint) }
							: {}),
					}),
				};
			};
			const acceptedResult = (runs: RunHandle[]) => ({
				content: [{ type: "text", text: `Accepted ${runs.length === 1 ? `run ${runs[0].runId} — ${runs[0].agent}` : `${runs.length} runs`}:\n` +
					runs.map((r) => `- run ${r.runId} — ${r.agent} · ${r.state}: "${truncateWithEllipsis(r.task.replace(/\s+/g, " "), MAX_TASK_SUMMARY_CHARS)}"`).join("\n") +
					'\n\nResults are pushed as runs settle — end your turn or keep working; do not poll. Acceptance may mean queued, not launched. Actions: {action: "cancel", runId} · {action: "sessions"}.' }],
				details: { mode: "accepted", results: [], accepted: runs.map((r) => ({ runId: r.runId, agent: r.agent, task: r.task, state: r.state })) } satisfies SubagentDetails,
			});
			const chainResults: SingleResult[] = [];
			toolSignal?.addEventListener("abort", abort, { once: true });
			try {
				if (hasChain) {
					const results = chainResults;
					let previous = "";
					for (let i = 0; i < tasks.length; i++) {
						if (epoch !== sessionEpoch || toolSignal?.aborted) return error("Chain stopped: parent session aborted.", "chain", results);
						const task = { ...tasks[i], task: tasks[i].task.replace(/\{previous\}/g, previous) };
						const partial: OnUpdateCallback | undefined = onUpdate ? (update) => onUpdate({ content: update.content, details: details("chain", [...results, ...(update.details?.results ?? [])]) }) : undefined;
						const result = await watcher.start(makeInput(task, i, partial)).result;
						results.push(result);
						if (isFailedResult(result)) return error(`Chain stopped at step ${i + 1} (${task.agent}): ${getResultOutput(result)}`, "chain", results);
						previous = getFinalOutput(result.messages);
					}
					const last = results[results.length - 1];
					return { content: [{ type: "text", text: withTouchedFiles(withSessionNote(last, getFinalOutput(last.messages) || "(no output)"), last.messages) }], details: details("chain", results) };
				}
				if (hasTasks) {
					const allResults: SingleResult[] = tasks.map((t) => ({ agent: t.agent, task: t.task, agentSource: "unknown", exitCode: -1, completedNormally: false, messages: [], stderr: "", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0, toolTurns: 0 } }));
					const emit = () => onUpdate?.({ content: [{ type: "text", text: parallelProgress(allResults) }], details: details("parallel", [...allResults]) });
					const inputs = tasks.map((task, i) => makeInput(task, i, asyncMode ? undefined : (update) => {
						if (update.details?.results[0]) allResults[i] = update.details.results[0];
						emit();
					}));
					const handles = watcher.startMany(inputs);
					if (asyncMode) return acceptedResult(handles);
					const results = await Promise.all(handles.map(async (handle, i) => {
						const result = await handle.result;
						allResults[i] = result;
						try { emit(); } catch { /* UI cannot change an outcome */ }
						return result;
					}));
					const summaries = results.map((r) => withTouchedFiles(`### [${r.agent}] ${isFailedResult(r) ? `failed${r.stopReason && r.stopReason !== "end" ? ` (${r.stopReason})` : ""}` : `completed${verdictSuffix(resultVerdict(r))}`}\n\n${truncateParallelOutput(getResultOutput(r))}`, r.messages));
					return { content: [{ type: "text", text: `Parallel: ${results.filter((r) => !isFailedResult(r)).length}/${results.length} succeeded\n\n${summaries.join("\n\n---\n\n")}` }], details: details("parallel", results) };
				}
				const handle = watcher.start(makeInput(tasks[0], 0, asyncMode ? undefined : onUpdate));
				if (resumeSession) {
					resuming.add(resumeSession);
					void handle.result.finally(() => resuming.delete(resumeSession));
				}
				if (asyncMode) return acceptedResult([handle]);
				const result = await handle.result;
				if (isFailedResult(result)) return error(withTouchedFiles(`Agent ${result.stopReason || "failed"}: ${getResultOutput(result)}`, result.messages), "single", [result]);
				return { content: [{ type: "text", text: withTouchedFiles(withSessionNote(result, getFinalOutput(result.messages) || "(no output)"), result.messages) }], details: details("single", [result]) };
			} catch (failure) {
				return error(failure instanceof Error ? failure.message : String(failure), mode, chainResults);
			} finally {
				toolSignal?.removeEventListener("abort", abort);
			}
		},

		renderCall(args: any, theme: any, _context: any) {
			// No instruction text here: the task prompt is the orchestrator's
			// message to the subagent, not something the user needs in the call
			// row — it is shown whole in the expanded result instead.
			if (args.chain && args.chain.length > 0) {
				let text =
					theme.fg("toolTitle", theme.bold("delegate ")) +
					theme.fg("accent", `chain (${args.chain.length} steps)`);
				for (let i = 0; i < Math.min(args.chain.length, 5); i++) {
					text += `\n  ${theme.fg("muted", `${i + 1}.`)} ${theme.fg("accent", args.chain[i].agent)}`;
				}
				if (args.chain.length > 5) text += `\n  ${theme.fg("muted", `... +${args.chain.length - 5} more`)}`;
				return new Text(text, 0, 0);
			}
			if (args.tasks && args.tasks.length > 0) {
				let text =
					theme.fg("toolTitle", theme.bold("delegate ")) +
					theme.fg("accent", `parallel (${args.tasks.length} tasks)`);
				for (const t of args.tasks.slice(0, 5)) {
					text += `\n  ${theme.fg("accent", t.agent)}`;
				}
				if (args.tasks.length > 5) text += `\n  ${theme.fg("muted", `... +${args.tasks.length - 5} more`)}`;
				return new Text(text, 0, 0);
			}
			const agentName = args.agent || "...";
			const text = theme.fg("toolTitle", theme.bold("delegate ")) + theme.fg("accent", agentName);
			return new Text(text, 0, 0);
		},

		renderResult(result: any, { expanded, isPartial }: any, theme: any, context: any) {
			const details = result.details as SubagentDetails | undefined;
			// Async acceptance (ADR-0014): compact dispatched-runs view. Collapsed is
			// one header line per run; ctrl+o expands to the full task text plus the
			// dimmed no-poll instruction. The raw content text is model-facing only.
			if (details?.mode === "accepted") {
				const container = new Container();
				for (const a of details.accepted ?? []) {
					container.addChild(
						new Text(
							`${theme.fg("warning", "◐")} ${theme.fg("toolTitle", theme.bold(`Run ${a.runId} — ${a.agent}`))}` +
								theme.fg("dim", " · accepted"),
							0,
							0,
						),
					);
					if (expanded && a.task) container.addChild(new Text(theme.fg("dim", a.task), 0, 0));
				}
				if (!expanded) {
					container.addChild(new Text(theme.fg("muted", "(Ctrl+O for task)"), 0, 0));
				}
				return container;
			}
			if (!details || details.results.length === 0) {
				const text = result.content[0];
				return new Text(text?.type === "text" ? text.text : "(no output)", 0, 0);
			}

			const mdTheme = getMarkdownTheme();

			const aggregateUsage = (results: SingleResult[]) => {
				const total = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 0 };
				for (const r of results) {
					total.input += r.usage.input;
					total.output += r.usage.output;
					total.cacheRead += r.usage.cacheRead;
					total.cacheWrite += r.usage.cacheWrite;
					total.cost += r.usage.cost;
					total.turns += r.usage.turns;
				}
				return total;
			};

			if (details.mode === "single" && details.results.length === 1) {
				const r = details.results[0];
				// Mid-run, pi re-invokes renderResult with isPartial=true and the child's
				// stopReason is transiently "toolUse" — render as running, not failed.
				const status = taskStatus(r, isPartial === true || context?.isPartial === true);
				const isRunning = status === "running";
				const isError = status === "failed";
				const icon = statusIcon(theme, status);
				const displayItems = getDisplayItems(r.messages);
				const finalOutput = getFinalOutput(r.messages);

				if (expanded) {
					const container = new Container();
					let header = `${icon} ${theme.fg("toolTitle", theme.bold(r.agent))}${theme.fg("muted", ` (${r.agentSource})`)}`;
					if (isError && r.stopReason) header += ` ${theme.fg("error", `[${r.stopReason}]`)}`;
					container.addChild(new Text(header, 0, 0));
					if (isError && r.errorMessage)
						container.addChild(new Text(theme.fg("error", `Error: ${r.errorMessage}`), 0, 0));
					container.addChild(new Spacer(1));
					container.addChild(new Text(theme.fg("muted", "─── Task ───"), 0, 0));
					container.addChild(new Text(theme.fg("dim", r.task), 0, 0));
					container.addChild(new Spacer(1));
					container.addChild(new Text(theme.fg("muted", "─── Output ───"), 0, 0));
					if (displayItems.length === 0 && !finalOutput) {
						container.addChild(new Text(theme.fg("muted", isRunning ? "(running...)" : "(no output)"), 0, 0));
					} else {
						for (const item of displayItems) {
							if (item.type === "toolCall") {
								container.addChild(
									new Text(theme.fg("muted", "→ ") + formatToolCall(item.name, item.args, theme.fg.bind(theme)), 0, 0),
								);
							}
						}
						if (finalOutput) {
							container.addChild(new Spacer(1));
							container.addChild(new Markdown(finalOutput.trim(), 0, 0, mdTheme));
						}
					}
					const usageStr = formatUsageStats(r.usage, r.model);
					if (usageStr) {
						container.addChild(new Spacer(1));
						container.addChild(new Text(theme.fg("dim", usageStr), 0, 0));
					}
					return container;
				}

				// Collapsed: one status line per agent, like the delivered run-result
				// push — the full task and output live in the expanded view.
				let text = `${icon} ${theme.fg("toolTitle", theme.bold(r.agent))}${theme.fg("muted", ` (${r.agentSource})`)}`;
				if (isError && r.stopReason) text += ` ${theme.fg("error", `[${r.stopReason}]`)}`;
				if (isError && r.errorMessage) text += `\n${theme.fg("error", `Error: ${r.errorMessage}`)}`;
				else if (isRunning) text += ` ${theme.fg("muted", "(running...)")}`;
				else if (!finalOutput) text += ` ${theme.fg("muted", "(no output)")}`;
				const usageStr = formatUsageStats(r.usage, r.model);
				if (usageStr) text += `\n${theme.fg("dim", usageStr)}`;
				text += `\n${theme.fg("muted", "(Ctrl+O to expand)")}`;
				return new Text(text, 0, 0);
			}

			const callIsPartial = isPartial === true || context?.isPartial === true;
			const { status: runState, successCount } = runStatus(details.results, callIsPartial);
			const total = details.results.length;
			// Yellow while any task runs, green when a finished run fully succeeded,
			// red only once it is finished with a failure.
			const icon = runState === "running" ? theme.fg("warning", "◐") : statusIcon(theme, runState);

			if (expanded) {
				const container = new Container();
				container.addChild(
					new Text(
						`${icon} ${theme.fg("toolTitle", theme.bold(details.mode + " "))}${theme.fg("accent", `${successCount}/${total}`)}`,
						0,
						0,
					),
				);
				for (const r of details.results) {
					const rIcon = statusIcon(theme, taskStatus(r, callIsPartial));
					const displayItems = getDisplayItems(r.messages);
					const finalOutput = getFinalOutput(r.messages);

					container.addChild(new Spacer(1));
					container.addChild(
						new Text(
							`${theme.fg("muted", r.step ? `─── Step ${r.step}: ` : "─── ") + theme.fg("accent", r.agent)} ${rIcon}`,
							0,
							0,
						),
					);
					container.addChild(new Text(theme.fg("muted", "Task: ") + theme.fg("dim", r.task), 0, 0));

					for (const item of displayItems) {
						if (item.type === "toolCall") {
							container.addChild(
								new Text(theme.fg("muted", "→ ") + formatToolCall(item.name, item.args, theme.fg.bind(theme)), 0, 0),
							);
						}
					}
					if (finalOutput) {
						container.addChild(new Spacer(1));
						container.addChild(new Markdown(finalOutput.trim(), 0, 0, mdTheme));
					}
					const taskUsage = formatUsageStats(r.usage, r.model);
					if (taskUsage) container.addChild(new Text(theme.fg("dim", taskUsage), 0, 0));
				}
				const usageStr = formatUsageStats(aggregateUsage(details.results));
				if (usageStr) {
					container.addChild(new Spacer(1));
					container.addChild(new Text(theme.fg("dim", `Total: ${usageStr}`), 0, 0));
				}
				return container;
			}

			let text = `${icon} ${theme.fg("toolTitle", theme.bold(details.mode + " "))}${theme.fg("accent", `${successCount}/${total}`)}`;
			// Collapsed: one status line per agent — no per-agent output.
			for (const r of details.results) {
				const st = taskStatus(r, callIsPartial);
				const rIcon = statusIcon(theme, st);
				text +=
					`\n${rIcon} ${theme.fg("muted", r.step ? `Step ${r.step}: ` : "")}${theme.fg("accent", r.agent)}` +
					(st === "running" ? theme.fg("muted", " (running...)") : "");
			}
			const usageStr = formatUsageStats(aggregateUsage(details.results));
			if (usageStr) text += `\n${theme.fg("dim", `Total: ${usageStr}`)}`;
			text += `\n${theme.fg("muted", "(Ctrl+O to expand)")}`;
			return new Text(text, 0, 0);
		},
	});
}
