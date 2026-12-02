// /flow <phase> [args]: run one step of a plan → spec → implement → review workflow.
// A phase optionally opens a new session, switches model and thinking level, then sends its prompt.
// Phases live in <agent-dir>/extensions/flow.json; each is {newSession?, model?, thinking?, prompt, ...}.
// A phase sends two messages: the user's own (a leading /skill:name or /command in the prompt plus
// the text typed after the phase name, with pasted images) and, when the rest of the prompt is not
// empty, a separate `flow` message carrying the phase's instructions.
// Prompt placeholders: {args} (marks where the typed text is required: it is never copied into the
// instructions), {task}, {spec}, {tickets}, {context}; {name?} is optional. When a required one is
// empty, nothing is sent and `/flow <phase> ` goes back in the editor.
// Flow state ({task, spec, previousSession}) is a custom session entry, copied into each new
// session, so a task URL is pasted once. A phase with `capture` records the issues its run created
// with `gh issue create` (read from that command's output, never from prose): for "spec" the first
// is the spec and the rest are tickets; for "tickets" all are tickets. `next` then goes in the editor.
// to-spec and to-tickets ask the user first, so capture stays armed across runs (footer status)
// until a run creates issues or another /flow phase starts.
// A model that is missing, unauthenticated or unset (for a new session) stops the phase: no guessing.
// The model switch happens in the new session's session_start: the old `pi` is stale by then,
// so the request is handed over on globalThis.
// Slash commands run before `input` handlers, so images pasted with Alt+V (pi-clipboard-image)
// are claimed over the event bus and sent with the prompt, keeping their `Image #N: <path>` lines.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";

const AGENT_DIR = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
const CONFIG_FILE = path.join(AGENT_DIR, "extensions", "flow.json");
export const SCHEMA_URL =
  "https://raw.githubusercontent.com/saifymatteo/pi-extensions/main/packages/pi-flow/schemas/flow.schema.json";
const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const ENTRY = "flow";
const MESSAGE = "flow";
const PENDING = Symbol.for("pi-flow.pending");
const ISSUE_URL = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+/g;
const ISSUE_CREATE = /\bgh\s+issue\s+create\b/;
const URL_RE = /https?:\/\/\S+/;

type Thinking = typeof THINKING_LEVELS[number];
export type Phase = {
  newSession?: boolean; start?: boolean; model?: string; thinking?: Thinking; prompt: string;
  capture?: "spec" | "tickets"; next?: string;
};
export type FlowState = { task?: string; spec?: string; tickets?: string[]; previousSession?: string };
type Model = NonNullable<ExtensionContext["model"]>;
type Image = { type: "image"; data: string; mimeType: string };
type Attachments = { images: Image[]; details: string };
type Pending = { model: Model; thinking?: Thinking; failed?: string };

// New-session phases ship without a model: /flow stops until flow.json names one.
export const DEFAULTS: { phases: Record<string, Phase> } = {
  phases: {
    grill: { newSession: true, start: true, thinking: "high", prompt: "/skill:grill-with-docs {args}" },
    spec: { newSession: false, prompt: "/skill:to-spec {args?}", capture: "spec", next: "/flow implement" },
    tickets: { newSession: false, prompt: "/skill:to-tickets {args?}\nSpec: {spec?}", capture: "tickets", next: "/flow implement" },
    implement: { newSession: true, thinking: "high", prompt: "/skill:implement-spec {args?}\nSpec: {spec}\n{tickets?}" },
    review: {
      newSession: true,
      thinking: "high",
      prompt: "{args?}\nReview the work on the current branch against its base branch.\n{context}\n" +
        "Check it against the spec and its tickets, or the original report when there is no spec. " +
        "Fix every fault you find, run the project's checks, then open a PR. Do not message anyone.",
    },
    bug: {
      newSession: true,
      start: true,
      thinking: "high",
      prompt: "{args}\nFix the bug reported above. Find the root cause, fix it on a new branch, run the project's checks and commit. " +
        "Do not open a PR or message anyone: /flow review does that next.",
    },
  },
};

// No usable default model exists, so the created file holds the default phases without models.
export function ensureConfig(): void {
  try {
    fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
    fs.writeFileSync(CONFIG_FILE, `${JSON.stringify({ $schema: SCHEMA_URL, ...DEFAULTS }, null, 2)}\n`, { flag: "wx" });
  } catch {
    // exists already, or the agent dir is read-only
  }
}

// Read on every command so edits apply without /reload. User phases override defaults by name.
export function readPhases(): Record<string, Phase> {
  let config: any;
  try {
    config = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
  } catch {
    // missing or invalid: defaults only
  }
  const phases: Record<string, Phase> = { ...DEFAULTS.phases };
  for (const [name, raw] of Object.entries<any>(config?.phases ?? {})) {
    if (typeof raw?.prompt !== "string") continue;
    phases[name] = {
      newSession: raw.newSession !== false,
      start: raw.start === true,
      model: typeof raw.model === "string" && raw.model.includes("/") ? raw.model : undefined,
      thinking: THINKING_LEVELS.includes(raw.thinking) ? raw.thinking : undefined,
      prompt: raw.prompt,
      capture: raw.capture === "spec" || raw.capture === "tickets" ? raw.capture : undefined,
      next: typeof raw.next === "string" ? raw.next : undefined,
    };
  }
  return phases;
}

/**
 * Split a phase prompt into the user's message (leading /command plus `args`) and the instructions
 * (the rest, placeholders filled). `missing` lists required placeholders that are empty.
 */
export function splitPrompt(template: string, args: string, values: Record<string, string | undefined>) {
  const command = template.match(/^\/\S+/)?.[0] ?? "";
  const missing: string[] = [];
  const instructions = template.slice(command.length).replace(/\{(args|task|spec|tickets|context)(\??)\}/g, (_, key: string, optional: string) => {
    const value = key === "args" ? args.trim() : values[key]?.trim();
    if (!value && !optional) missing.push(key);
    return key === "args" ? "" : value ?? "";
  });
  return {
    user: [command, args.trim()].filter(Boolean).join(" "),
    // Trim each line and drop a label left without its optional value ("Spec: ").
    instructions: instructions.split("\n").map((line) => line.trim()).filter((line) => !/^[\w ]+:$/.test(line))
      .join("\n").replace(/\n{3,}/g, "\n\n").trim(),
    missing,
  };
}

const MISSING_LABELS: Record<string, string> = { args: "your text", task: "a task URL", spec: "a spec URL", tickets: "ticket URLs", context: "a task or spec URL" };

export function contextLines(state: FlowState): string {
  return [
    state.task && `Task: ${state.task}`,
    state.spec && `Spec: ${state.spec}`,
    state.tickets?.length && `Tickets: ${state.tickets.join(" ")}`,
    state.previousSession && `Previous session (read it for the original request or report): ${state.previousSession}`,
  ].filter(Boolean).join("\n");
}

/** Issue URLs printed by `gh issue create` tool calls of a run, in creation order. */
export function createdIssues(messages: readonly any[]): string[] {
  const creates = new Set<string>();
  const urls: string[] = [];
  for (const message of messages) {
    if (message?.role === "assistant") {
      for (const part of message.content ?? []) {
        if (part?.type === "toolCall" && ISSUE_CREATE.test(JSON.stringify(part.arguments ?? {}))) creates.add(part.id);
      }
    } else if (message?.role === "toolResult" && creates.has(message.toolCallId) && !message.isError) {
      const output = (message.content ?? []).map((p: any) => p?.text ?? "").join("\n");
      for (const [url] of output.matchAll(ISSUE_URL)) if (!urls.includes(url)) urls.push(url);
    }
  }
  return urls;
}

/** The phase's model, or why the phase must stop. */
export function resolveModel(ctx: ExtensionContext, name: string, phase: Phase): { model?: Model; error?: string } {
  if (!phase.model) {
    return phase.newSession ? { error: `pi-flow: set phases.${name}.model ("provider/model-id") in ${CONFIG_FILE}` } : {};
  }
  const slash = phase.model.indexOf("/");
  const model = ctx.modelRegistry.find(phase.model.slice(0, slash), phase.model.slice(slash + 1));
  if (!model) return { error: `pi-flow: model ${phase.model} (phases.${name}.model) is not in the model registry. Check /model.` };
  if (!ctx.modelRegistry.hasConfiguredAuth(model)) return { error: `pi-flow: no credentials for ${phase.model}. Run /login first.` };
  return { model };
}

/** Images pi-clipboard-image queued for `text`'s `[Image #N]` markers; none when it is not loaded. */
export async function claimImages(pi: ExtensionAPI, text: string): Promise<Attachments> {
  let claimed: Promise<Attachments> | undefined;
  pi.events.emit("pi-clipboard-image:claim", { version: 1, text, accept: (result: Promise<Attachments>) => { claimed = result; } });
  return (await claimed) ?? { images: [], details: "" };
}

type Sender = {
  sendMessage(message: { customType: string; content: string; display: boolean }, options: { triggerTurn?: boolean; deliverAs?: "nextTurn" }): unknown;
  sendUserMessage(content: string | (Image | { type: "text"; text: string })[], options: { expandPromptTemplates: boolean }): unknown;
};

/** The user's message stays as typed; instructions and image paths follow as one `flow` message. */
async function send(target: Sender, user: string, instructions: string, { images, details }: Attachments) {
  const extra = [instructions, details].filter(Boolean).join("\n\n");
  if (!user) {
    await target.sendMessage({ customType: MESSAGE, content: extra, display: true }, { triggerTurn: true });
    return;
  }
  if (extra) await target.sendMessage({ customType: MESSAGE, content: extra, display: true }, { deliverAs: "nextTurn" });
  await target.sendUserMessage(images.length ? [{ type: "text", text: user }, ...images] : user, { expandPromptTemplates: true });
}

function readState(ctx: ExtensionContext): FlowState {
  const entry = ctx.sessionManager.getBranch().findLast((e: any) => e.type === "custom" && e.customType === ENTRY) as any;
  return { ...(entry?.data ?? {}) };
}

export default function (pi: ExtensionAPI) {
  ensureConfig();
  let capturing: Phase | undefined;

  // Runs in the new session's extension instance, whose `pi` is live.
  pi.on("session_start", async (event, ctx) => {
    const pending = (globalThis as any)[PENDING] as Pending | undefined;
    if (event.reason !== "new" || !pending) return;
    if (!(await pi.setModel(pending.model))) pending.failed = `pi-flow: could not switch to ${pending.model.provider}/${pending.model.id}.`;
    else if (pending.thinking) pi.setThinkingLevel(pending.thinking);
  });

  pi.on("agent_end", async (event, ctx) => {
    const phase = capturing;
    if (!phase) return;
    const issues = createdIssues(event.messages);
    if (!issues.length) return;
    capturing = undefined;
    ctx.ui.setStatus("flow", undefined);
    const state = readState(ctx);
    const [first, ...rest] = issues;
    const spec = phase.capture === "spec" ? first : state.spec;
    const created = phase.capture === "spec" ? rest : issues;
    const tickets = [...(state.tickets ?? []), ...created.filter((url) => !(state.tickets ?? []).includes(url))];
    pi.appendEntry(ENTRY, { ...state, spec, tickets });
    if (phase.next && !ctx.ui.getEditorText().trim()) ctx.ui.setEditorText(phase.next);
    const summary = [phase.capture === "spec" && `spec ${spec}`, created.length && `${created.length} ticket(s)`].filter(Boolean).join(", ");
    ctx.ui.notify(`pi-flow: saved ${summary}.${phase.next ? ` Press Enter to run ${phase.next}.` : ""}`, "info");
  });

  async function run(name: string, phase: Phase, args: string, ctx: ExtensionCommandContext) {
    if (!ctx.isIdle()) return ctx.ui.notify("pi-flow: wait for the agent to finish (or press Esc) first.", "warning");
    // A starting phase begins a new piece of work: earlier task and spec do not carry over.
    const state = phase.start ? {} : readState(ctx);
    const { model, error } = resolveModel(ctx, name, phase);
    if (error) return ctx.ui.notify(error, "error");
    // `/flow implement <spec-url> [ticket-urls...]` replaces the saved spec and tickets.
    let rest = args;
    if (name === "implement" && URL_RE.test(args)) {
      const urls = args.match(new RegExp(URL_RE, "g"))!;
      state.spec = urls[0];
      state.tickets = urls.slice(1);
      rest = args.replace(new RegExp(URL_RE, "g"), "").trim();
    } else if (!state.task && URL_RE.test(args)) state.task = args.match(URL_RE)![0];
    const previousSession = phase.newSession && !phase.start ? ctx.sessionManager.getSessionFile() : undefined;
    const next: FlowState = { ...state, ...(previousSession ? { previousSession } : {}) };
    const { user, instructions, missing } = splitPrompt(phase.prompt, rest, {
      task: next.task, spec: next.spec, tickets: next.tickets?.length ? `Tickets: ${next.tickets.join(" ")}` : undefined, context: contextLines(next),
    });
    const retry = `/flow ${name} ${args}`.trimEnd() + " ";
    if (missing.length) {
      ctx.ui.setEditorText(retry);
      return ctx.ui.notify(`pi-flow ${name}: add ${[...new Set(missing.map((key) => MISSING_LABELS[key]))].join(" and ")}, then press Enter.`, "info");
    }
    if (!user && !instructions) return ctx.ui.notify(`pi-flow ${name}: nothing to send. Type your text after /flow ${name}.`, "info");
    // Claimed before any session switch: the old session's pi-clipboard-image queue goes with it.
    const attachments = await claimImages(pi, args);

    if (!phase.newSession) {
      if (model && !(await pi.setModel(model))) return ctx.ui.notify(`pi-flow: could not switch to ${phase.model}.`, "error");
      if (phase.thinking) pi.setThinkingLevel(phase.thinking);
      pi.appendEntry(ENTRY, state);
      capturing = phase.capture ? phase : undefined;
      ctx.ui.setStatus("flow", capturing && `flow: waiting for the ${phase.capture} issue(s)`);
      await send(pi as unknown as Sender, user, instructions, attachments);
      return;
    }

    capturing = undefined;
    const pending: Pending = { model: model!, thinking: phase.thinking };
    (globalThis as any)[PENDING] = pending;
    const result = await ctx.newSession({
      parentSession: previousSession,
      setup: async (sm) => { sm.appendCustomEntry(ENTRY, next); },
      withSession: async (ctx) => {
        delete (globalThis as any)[PENDING];
        if (pending.failed) {
          ctx.ui.setEditorText(retry);
          ctx.ui.notify(`${pending.failed} Nothing was sent. Fix the model, then press Enter to run it again.`, "error");
          return;
        }
        await send(ctx, user, instructions, attachments);
      },
    });
    if (result.cancelled) delete (globalThis as any)[PENDING];
  }

  pi.registerCommand("flow", {
    description: "Run a workflow phase: grill, spec, tickets, implement, review, bug",
    getArgumentCompletions: (prefix: string) => {
      if (prefix.includes(" ")) return null;
      const items = Object.entries(readPhases()).filter(([name]) => name.startsWith(prefix))
        .map(([name, phase]) => ({ value: name, label: name, description: phase.model ?? (phase.newSession ? "no model set" : "current model") }));
      return items.length > 0 ? items : null;
    },
    handler: async (args, ctx) => {
      // Keep the rest verbatim: a pasted bug report keeps its line breaks.
      const name = args.trim().split(/\s+/)[0] ?? "";
      const phases = readPhases();
      const phase = phases[name];
      if (!phase) return ctx.ui.notify(`Usage: /flow <${Object.keys(phases).join("|")}> [args]. Phases: ${CONFIG_FILE}`, "info");
      await run(name, phase, args.trim().slice(name.length).trim(), ctx);
    },
  });
}
