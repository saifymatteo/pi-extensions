import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { basename } from "node:path";
import process from "node:process";
import { windowsConsoleInterruptScript } from "./windows-console";

export type StopMode = "graceful" | "force";

export interface ProcessIdentity {
	pid: number;
	/** OS birth identifier, not a capture timestamp. Windows callers must supply a native PID. */
	started: string;
	/** Unix only: the job's unique JOB_MARKER value. */
	marker?: string;
}

/** Environment variable set for each Unix job. Children inherit it, even after setsid. */
export const JOB_MARKER = "PI_BG_JOB";

interface ProcessRow extends ProcessIdentity {
	ppid: number;
	/** Unix only: process group and session. */
	pgid?: number;
	sess?: string;
	dead?: boolean;
}

const WINDOWS = process.platform === "win32";
const GRACE_MS = 3_000;
// Retain authenticated descendants after a partial failure so retry cannot forget
// survivors just because their launcher exited during the previous stop.
const pendingTrees = new WeakMap<ProcessIdentity, Map<number, ProcessRow>>();
// Children that left the job's tree and group. Only a force kill moves them into pendingTrees.
const detachedChildren = new WeakMap<ProcessIdentity, ProcessRow[]>();

function validatePid(pid: number): void {
	if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) {
		throw new Error(`Unsafe process PID: ${pid}`);
	}
}

function validateIdentity(identity: ProcessIdentity): void {
	validatePid(identity.pid);
	if (typeof identity.started !== "string" || !identity.started || !Number.isFinite(Date.parse(identity.started))) {
		throw new Error("Missing or invalid process birth identity");
	}
}

function run(file: string, args: string[], signal?: AbortSignal): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile(file, args, {
			encoding: "utf8", windowsHide: true, timeout: 60_000, maxBuffer: 16 * 1024 * 1024, signal, // Win32_Process scans can take 20s+ under load
			env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
		}, (error, stdout, stderr) => {
			if (error) reject(error);
			else if (stderr.trim()) reject(new Error(`Process command reported: ${stderr.trim()}`));
			else resolve(stdout);
		});
	});
}

function powershell(script: string, signal?: AbortSignal): Promise<string> {
	return run("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
		`$ErrorActionPreference='Stop'; ${script}`], signal);
}

async function processTable(signal?: AbortSignal): Promise<Map<number, ProcessRow>> {
	let rows: ProcessRow[];
	if (WINDOWS) {
		const output = await powershell(`$rows = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate -ErrorAction Stop | ForEach-Object {
			@{pid=[int]$_.ProcessId; ppid=[int]$_.ParentProcessId;
			started=$(if ($null -ne $_.CreationDate) {$_.CreationDate.ToUniversalTime().ToString('o')} else {''})}
		}); ConvertTo-Json -Compress -InputObject $rows`, signal);
		const parsed: unknown = JSON.parse(output);
		if (!Array.isArray(parsed)) throw new Error("Invalid CIM process table");
		rows = parsed;
	} else {
		const output = await run("ps", ["-A", "-o", "pid=", "-o", "ppid=", "-o", "pgid=", "-o", "sess=", "-o", "lstart=", "-o", "stat="], signal);
		rows = output.split(/\r?\n/).filter(line => line.trim()).map(line => {
			const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(\S+)\s*$/.exec(line);
			if (!match) throw new Error("Invalid ps process table row");
			return { pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]), sess: match[4],
				started: match[5].replace(/\s+/g, " ") + " UTC", dead: /^[ZX]/.test(match[6]) };
		});
	}
	const table = new Map<number, ProcessRow>();
	for (const row of rows) {
		if (!row || !Number.isSafeInteger(row.pid) || row.pid < 0 || !Number.isSafeInteger(row.ppid) || row.ppid < 0 ||
			typeof row.started !== "string" || (row.started && !Number.isFinite(Date.parse(row.started))) || table.has(row.pid)) {
			throw new Error("Invalid process table");
		}
		table.set(row.pid, row);
	}
	// A successful but empty/filtered listing cannot establish absence safely.
	if (!table.has(process.pid)) throw new Error("Incomplete process table (self missing)");
	return table;
}

function matching(table: Map<number, ProcessRow>, identity: ProcessIdentity): ProcessRow | undefined {
	const row = table.get(identity.pid);
	return row?.started === identity.started && !row.dead ? row : undefined;
}

/** Snapshot descendants only through verified, live ancestors. Never follow a reused parent PID. */
function descendants(table: Map<number, ProcessRow>, roots: ProcessIdentity[]): ProcessRow[] {
	const found = new Map<number, ProcessRow>();
	const queue = roots.map(root => matching(table, root)).filter((row): row is ProcessRow => !!row);
	for (const root of queue) found.set(root.pid, root);
	for (let i = 0; i < queue.length; i++) {
		const parent = queue[i];
		for (const child of table.values()) {
			if (child.ppid !== parent.pid || child.pid === parent.pid || child.dead) continue;
			validateIdentity(child);
			// Windows retains the numeric parent PID after exit; it may now belong to a newer process.
			if (Date.parse(child.started) < Date.parse(parent.started)) continue;
			if (!found.has(child.pid)) {
				found.set(child.pid, child);
				queue.push(child);
			}
		}
	}
	return [...found.values()];
}

/**
 * Live members of the job's own process group. `set -m` makes the job a group leader, and
 * orphans keep the group after their parent exits. The OS does not reuse a PID while a group
 * with that ID exists, so a different process at the leader's PID means the group is not ours.
 * Children that call setsid leave the group; markedPids finds those.
 */
function groupMembers(table: Map<number, ProcessRow>, leader: ProcessRow): ProcessRow[] {
	if (leader.pgid !== leader.pid) return [];
	const current = table.get(leader.pid);
	if (current && current.started !== leader.started) return [];
	return [...table.values()].filter(row => !row.dead && row.pgid === leader.pid && row.sess === leader.sess &&
		Date.parse(row.started) >= Date.parse(leader.started));
}

/** Everything alive that belongs to the job: tracked processes, its group, and their descendants. */
function ownedProcesses(table: Map<number, ProcessRow>, identity: ProcessIdentity, targets: Map<number, ProcessRow>): ProcessRow[] {
	const leader = targets.get(identity.pid) ?? matching(table, identity);
	const members = leader ? groupMembers(table, leader) : [];
	return descendants(table, [identity, ...targets.values(), ...members]);
}

/**
 * PIDs whose environment carries the job's marker. macOS hides the environment of
 * Apple's own binaries, so those are not found there. Never log this environment: it holds secrets.
 */
async function markedPids(marker: string, signal?: AbortSignal): Promise<number[]> {
	const entry = `${JOB_MARKER}=${marker}`;
	if (process.platform === "darwin") {
		// ps escapes newlines, so each process stays on one line.
		const output = await run("ps", ["-A", "-E", "-ww", "-o", "pid=", "-o", "command="], signal);
		return output.split("\n").filter(line => line.split(" ").includes(entry)).map(line => Number.parseInt(line, 10));
	}
	if (process.platform !== "linux") return [];
	const pids = (await readdir("/proc")).filter(name => /^\d+$/.test(name));
	const marked = await Promise.all(pids.map(async pid => {
		// Other users' processes are unreadable, and any process can exit during the scan.
		const environment = await readFile(`/proc/${pid}/environ`, "utf8").catch(() => "");
		return environment.split("\0").includes(entry);
	}));
	return pids.filter((_pid, index) => marked[index]).map(Number);
}

/**
 * Add everything the job owns in this snapshot to `targets` and return it. Detached children
 * may be shared daemons, so they are only remembered unless `adoptDetached` is set.
 * The snapshot is older than the marker scan: a PID that still has its snapshot birth time
 * when it is signaled is the same process that carried the marker.
 */
async function updateTargets(table: Map<number, ProcessRow>, identity: ProcessIdentity, targets: Map<number, ProcessRow>,
	adoptDetached: boolean, signal?: AbortSignal): Promise<ProcessRow[]> {
	let owned = ownedProcesses(table, identity, targets);
	const ownedPids = new Set(owned.map(row => row.pid));
	const marked = identity.marker ? await markedPids(identity.marker, signal) : [];
	const detached = marked.map(pid => table.get(pid)).filter((row): row is ProcessRow => !!row && !row.dead && !ownedPids.has(row.pid));
	if (adoptDetached) owned = descendants(table, [...owned, ...detached]);
	detachedChildren.set(identity, adoptDetached ? [] : detached);
	for (const row of owned) targets.set(row.pid, row);
	return owned;
}

/** An exited/reused parent cannot authenticate newly observed children. Do not adopt them. */
function uncertainChildren(table: Map<number, ProcessRow>, targets: Map<number, ProcessRow>): boolean {
	return [...table.values()].some(row => {
		const parent = targets.get(row.ppid);
		return parent && !row.dead && !matching(table, parent) &&
			targets.get(row.pid)?.started !== row.started &&
			(!row.started || Date.parse(row.started) >= Date.parse(parent.started));
	});
}

/** Snapshot ownership evidence only; this cheap query does not establish liveness. */
export function hasTrackedDescendants(identity: ProcessIdentity): boolean {
	const tracked = [...(pendingTrees.get(identity)?.keys() ?? [])];
	return tracked.some(pid => pid !== identity.pid) || !!detachedChildren.get(identity)?.length;
}

/** "123 (node), 456 (tmux)" for the detached children seen by the last scan; empty when there are none. */
export async function describeDetached(identity: ProcessIdentity): Promise<string> {
	const pids = (detachedChildren.get(identity) ?? []).map(row => row.pid);
	if (!pids.length) return "";
	// macOS comm is the program path. Linux comm is a thread name ("MainThread" for Node), so use
	// the first word of args there; the other words can hold secrets.
	const [column, row] = process.platform === "darwin" ? ["comm=", /^\s*(\d+)\s+(.+?)\s*$/] as const : ["args=", /^\s*(\d+)\s+(\S+)/] as const;
	// ps fails when every PID is already gone; the PIDs alone are still useful.
	const output = await run("ps", ["-o", "pid=", "-o", column, "-p", pids.join(",")]).catch(() => "");
	const names = new Map(output.split("\n").map(line => {
		const [, pid, command] = row.exec(line) ?? [];
		return [Number(pid), basename(command ?? "")] as const;
	}));
	return pids.map(pid => names.get(pid) ? `${pid} (${names.get(pid)})` : String(pid)).join(", ");
}

/** Capture a real OS PID and known descendants. Does not translate MSYS PIDs. */
export async function captureProcess(pid: number, signal?: AbortSignal, marker?: string): Promise<ProcessIdentity> {
	validatePid(pid);
	const table = await processTable(signal);
	let row = table.get(pid);
	if (!row || row.dead) {
		// `server &` can end the job before this first scan. Its orphans still carry the job's group or marker.
		const marked = new Set(marker ? await markedPids(marker, signal) : []);
		const orphan = [...table.values()].find(member => (member.pgid === pid || marked.has(member.pid)) && !member.dead);
		if (!orphan) throw new Error(`Process ${pid} is gone`);
		row ??= { ...orphan, pid, ppid: 0, dead: true };
	}
	validateIdentity(row);
	const identity: ProcessIdentity = { pid: row.pid, started: row.started, ...(marker && { marker }) };
	// Remember already-owned descendants at launch, not only at the first stop.
	// A launcher exiting later must not make these children undiscoverable.
	const targets = new Map([[row.pid, row]]);
	await updateTargets(table, identity, targets, false, signal);
	pendingTrees.set(identity, targets);
	return identity;
}

/** After the command ends, record orphans started since the launch capture, so they can still be stopped. */
export async function trackLeftovers(identity: ProcessIdentity, signal?: AbortSignal): Promise<void> {
	const targets = pendingTrees.get(identity);
	if (WINDOWS || !targets) return;
	await updateTargets(await processTable(signal), identity, targets, false, signal);
}

function windowsKillScript(identity: ProcessIdentity): string {
	// CIM records microseconds; .NET also exposes a seventh, 100ns digit.
	const birth = identity.started.replace(/(\.\d{6})\dZ$/, "$1Z").replace(/'/g, "''");
	return `$p = $null;
		try { $p = [System.Diagnostics.Process]::GetProcessById(${identity.pid}) }
		catch {
			if ($_.Exception -isnot [System.ArgumentException] -and
				$_.Exception.InnerException -isnot [System.ArgumentException]) { throw }
		}
		if ($null -ne $p) {
			try {
				# Cache the OS handle before checking birth; act on that same process object.
				$null = $p.Handle;
				if (($p.StartTime.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.ffffff') + 'Z') -ceq '${birth}') {
					$p.Kill()
				}
			} finally { $p.Dispose() }
		}`;
}

async function signalAll(targets: ProcessIdentity[], mode: StopMode): Promise<void> {
	for (const identity of targets) validateIdentity(identity);
	if (WINDOWS) {
		// One interpreter, not one per descendant. Every kill validates the birth
		// identity against an open OS handle; console interruption is separate.
		if (targets.length) await powershell(targets.map(windowsKillScript).join("\n"));
		return;
	}
	for (const identity of targets) {
		// ps + kill is not atomic; keep the check immediately adjacent to each signal.
		if (!matching(await processTable(), identity)) continue;
		try { process.kill(identity.pid, mode === "force" ? "SIGKILL" : "SIGINT"); }
		catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
	}
}

/**
 * Stop the snapshotted tree without automatic escalation. Graceful means SIGINT
 * on Unix or a safely isolated console Ctrl+C on Windows; force skips grace.
 * 'gone' means the root was already absent/reused before
 * any action; 'stopped' means all tracked identities are gone; 'stuck' means a
 * survivor or newly observed descendant remains. Enumeration/permission errors
 * reject, never masquerade as absence. No names, ports, or PID 0 used;
 * the job's group only finds candidates, and each PID is verified before its signal.
 *
 * Force also ends children that left the group with setsid; graceful leaves them
 * running for describeDetached to report, because they can be shared daemons.
 *
 * This is best-effort process control, not containment: a detached child that also
 * drops the job's environment marker cannot be found. Unix ps birth times
 * have one-second precision, and portable PID signaling has an unavoidable
 * check/signal race. Stronger guarantees require OS job objects/pidfds.
 */
export async function stopProcessTree(identity: ProcessIdentity, mode: StopMode = "force"): Promise<"stopped" | "gone" | "stuck"> {
	validateIdentity(identity);
	if (mode !== "graceful" && mode !== "force") throw new Error("Invalid process stop mode");
	let table = await processTable();
	const previous = pendingTrees.get(identity);
	if (!matching(table, identity) && !previous && !identity.marker) return "gone";
	const force = mode === "force";
	const targets = previous ?? new Map<number, ProcessRow>();
	await updateTargets(table, identity, targets, force);
	// Validate the entire snapshot before taking any destructive action.
	for (const target of targets.values()) validateIdentity(target);
	pendingTrees.set(identity, targets);
	const live = [...targets.values()].filter(target => matching(table, target));
	if (!live.length && !uncertainChildren(table, targets)) {
		pendingTrees.delete(identity);
		return "gone";
	}
	if (WINDOWS && mode === "graceful") {
		// A console event reaches its console, not a PID. The helper authenticates
		// every attached process and rejects shared/unknown consoles before sending.
		if (live.length) await powershell(windowsConsoleInterruptScript(live[0], live, process.pid));
	} else await signalAll(live.reverse(), mode);
	// Graceful stopping never kills survivors. Force only waits for OS retirement.
	await new Promise(resolve => setTimeout(resolve, mode === "graceful" ? GRACE_MS : 100));
	table = await processTable();
	const uncertain = uncertainChildren(table, targets);
	const survivors = await updateTargets(table, identity, targets, force);
	if (uncertain || survivors.length) return "stuck";
	pendingTrees.delete(identity);
	return "stopped";
}
