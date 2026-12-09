// Adds two dim, right-aligned rows per prompt in the TUI transcript: the time the prompt was sent
// (below the prompt and its attachments), and the time the final reply finished plus the total time
// ("14:32:20 · 12.4s"). Never one per message: Pi puts a blank line before every custom entry, so
// per-message rows doubled tool runs.
// Stamps are custom session entries: saved with the session, never sent to the model. They store
// only epoch milliseconds, so `/stamp settings` changes reformat old stamps too.
// Config: <agent-dir>/extensions/stamp.json (`clock`, `showDuration`), global only.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const ENTRY_TYPE = "stamp";
const AGENT_DIR = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
const CONFIG_FILE = path.join(AGENT_DIR, "extensions", "stamp.json");
const SCHEMA_URL = "https://raw.githubusercontent.com/saifymatteo/pi-extensions/main/packages/pi-stamp/schemas/stamp.schema.json";
const CLOCKS = ["24h", "12h"] as const;
type Clock = typeof CLOCKS[number];
type Config = { clock: Clock; showDuration: boolean };
type Stamp = { timestamp: number; durationMs?: number };

const DEFAULTS: Config = { clock: "24h", showDuration: true };

/** `/stamp settings` fields. Exported for tests. */
export const SETTINGS_FIELDS = [
  { key: "clock", label: "Clock", type: "enum", options: CLOCKS, default: DEFAULTS.clock,
    description: "24h shows 14:32:08; 12h shows 2:32:08 PM." },
  { key: "showDuration", label: "Response time", type: "boolean", default: DEFAULTS.showDuration,
    description: "Show the total time from the prompt to the final reply on the finish row." },
] as const;

/** Creates the global config once with `$schema` and every default; never overwrites. */
export function ensureConfig(): void {
  try {
    fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
    fs.writeFileSync(CONFIG_FILE, `${JSON.stringify({ $schema: SCHEMA_URL, ...DEFAULTS }, null, 2)}\n`, { flag: "wx" });
  } catch {
    // exists already, or the agent dir is read-only
  }
}

/** Reads the global config; invalid or missing keys fall back to defaults. `$schema` is ignored. */
export function readConfig(): Config {
  let raw: any;
  try {
    raw = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
  } catch {
    // missing or invalid config
  }
  return {
    clock: CLOCKS.includes(raw?.clock) ? raw.clock : DEFAULTS.clock,
    showDuration: typeof raw?.showDuration === "boolean" ? raw.showDuration : DEFAULTS.showDuration,
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

function formatDuration(ms: number): string {
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}m ${pad(seconds % 60)}s`;
}

/** Stamp label: local time, a date prefix when not today, and the reply time when shown. */
export function formatStamp(stamp: Stamp, config: Config, now = new Date()): string {
  const date = new Date(stamp.timestamp);
  const hours = date.getHours();
  const time = config.clock === "12h"
    ? `${hours % 12 || 12}:${pad(date.getMinutes())}:${pad(date.getSeconds())} ${hours < 12 ? "AM" : "PM"}`
    : `${pad(hours)}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  const sameDay = date.toDateString() === now.toDateString();
  const day = sameDay ? "" : `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `;
  const duration = config.showDuration && stamp.durationMs !== undefined ? ` · ${formatDuration(stamp.durationMs)}` : "";
  return `${day}${time}${duration}`;
}

export default function (pi: ExtensionAPI) {
  ensureConfig();
  let config = readConfig();
  let tui = false;
  // Time of the first user message in the current run; steering messages keep the first.
  let promptAt: number | undefined;
  let promptStamped = false;

  // Waits for the first assistant message: attachments, previews and other custom messages that
  // extensions add to the prompt are saved by then, so the row lands below all of them.
  const stampPrompt = () => {
    if (promptAt === undefined || promptStamped) return;
    pi.appendEntry<Stamp>(ENTRY_TYPE, { timestamp: promptAt });
    promptStamped = true;
  };

  pi.registerEntryRenderer<Stamp>(ENTRY_TYPE, (entry, _options, theme) => {
    if (typeof entry.data?.timestamp !== "number") return undefined;
    const stamp = entry.data;
    return {
      render: (width: number) => {
        const label = formatStamp(stamp, config).slice(0, Math.max(0, width));
        return [" ".repeat(width - label.length) + theme.fg("dim", label)];
      },
      invalidate() {},
    };
  });

  pi.on("session_start", (_event, ctx) => {
    tui = ctx.mode === "tui";
    config = readConfig();
    promptAt = undefined;
    promptStamped = false;
  });

  pi.on("message_start", (event) => {
    if ((event.message as { role: string }).role === "assistant") stampPrompt();
  });

  pi.on("message_end", (event) => {
    const { role, timestamp } = event.message as { role: string; timestamp?: number };
    if (tui && role === "user" && typeof timestamp === "number") promptAt ??= timestamp;
  });

  // Every message of the run is saved by agent_end, so the row lands below the final reply.
  pi.on("agent_end", () => {
    if (promptAt !== undefined) {
      stampPrompt();
      const doneAt = Date.now();
      pi.appendEntry<Stamp>(ENTRY_TYPE, { timestamp: doneAt, durationMs: Math.max(0, doneAt - promptAt) });
    }
    promptAt = undefined;
    promptStamped = false;
  });

  pi.registerCommand("stamp", {
    description: "Transcript timestamps: /stamp settings",
    getArgumentCompletions: (prefix: string) => [
      { value: "settings", label: "settings", description: "Edit clock format and response time" },
    ].filter((item) => item.value.startsWith(prefix)),
    handler: async (args, ctx) => {
      if (args.trim() !== "settings") {
        ctx.ui.notify("Usage: /stamp settings", "warning");
        return;
      }
      const { jsonFileScope, openSettingsDialog } = await import("@saifymatteo/pi-kit/settings-dialog");
      await openSettingsDialog(ctx, {
        title: "Stamp settings",
        scopes: [jsonFileScope("global", CONFIG_FILE, SCHEMA_URL)],
        fields: [...SETTINGS_FIELDS],
        onSaved: () => { config = readConfig(); },
      });
    },
  });
}
