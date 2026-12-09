// Helpers for tools that query a per-directory code index (CodeGraph's
// .codegraph/, Zvec-Grep's .zvec-grep/). Node built-ins only; stateless.
import { existsSync, readdirSync } from "node:fs";
import * as path from "node:path";

const SKIP_DIRS = new Set(["node_modules", "vendor", ".git", "dist", "build"]);

// Indexed directories strictly below `root`, up to `maxDepth` levels down, as
// paths relative to `root`. A monorepo root's index usually leaves out its
// sub-projects (they are gitignored there), so a query at the root misses them.
export function nestedIndexes(root: string, marker: string, maxDepth = 3): string[] {
	const found: string[] = [];
	const walk = (dir: string, depth: number) => {
		if (depth > maxDepth) return;
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const e of entries) {
			if (!e.isDirectory() || e.name.startsWith(".") || SKIP_DIRS.has(e.name)) continue;
			const child = path.join(dir, e.name);
			if (existsSync(path.join(child, marker))) found.push(path.relative(root, child));
			walk(child, depth + 1);
		}
	};
	walk(root, 1);
	return found.sort();
}

// One line telling the model which sub-project indexes this query skipped.
export function nestedIndexHint(nested: string[], toolName: string): string {
	if (!nested.length) return "";
	return `\n\n[${toolName}: this index excludes the separately indexed sub-projects ${nested.join(", ")}; pass path=<sub-project> to query one.]`;
}

// Cap tool output so one call cannot flood the context: every line is cut to
// `maxLineChars` (minified bundles are single huge lines), then the text is cut
// to `maxChars` at a line boundary, with a note saying how much was dropped.
export function capOutput(text: string, maxChars: number, maxLineChars = 400): string {
	const lines = text.split("\n").map((l) => (l.length > maxLineChars ? `${l.slice(0, maxLineChars)}…` : l));
	let size = 0;
	let kept = 0;
	for (const line of lines) {
		if (size + line.length + 1 > maxChars) break;
		size += line.length + 1;
		kept++;
	}
	const body = lines.slice(0, kept).join("\n");
	if (kept === lines.length) return body;
	return `${body}\n\n[Output capped: ${kept} of ${lines.length} lines shown. Narrow the query, or add globs/limit.]`;
}
