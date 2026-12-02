/**
 * Report verdict: every Worker starts its final message with one word —
 * `done`, `question` or `blocked` — so the parent (and the widget) can route a
 * result without reading its prose. Borrowed from Project Architect's report
 * contract. Parsing is lenient (markdown and punctuation around the word are
 * ignored); a report without the word has no verdict and renders as before.
 */
import type { Message } from "@earendil-works/pi-ai";

export type Verdict = "done" | "question" | "blocked";

/** The last assistant text of a transcript: a Worker's final report. */
export function getFinalOutput(messages: Message[]): string {
	for (let i = messages.length - 1; i >= 0; i--) {
		const msg = messages[i];
		if (msg.role === "assistant") {
			for (const part of msg.content) {
				if (part.type === "text") return part.text;
			}
		}
	}
	return "";
}

/** Appended to every child's system prompt, builtin and custom agents alike. */
export const VERDICT_INSTRUCTION =
	"# Report verdict\n" +
	"Start your final message with exactly one word on its own line, before any other report section:\n" +
	"- `done`: the task is finished and verified.\n" +
	"- `question`: a decision only the orchestrator or the user can make; state it with your recommended answer.\n" +
	"- `blocked`: you cannot proceed; give the evidence and a recommendation.";

export function parseVerdict(text: string | undefined): Verdict | undefined {
	const word = text?.trimStart().match(/^[#*_`>\s-]*([a-z]+)/i)?.[1]?.toLowerCase();
	return word === "done" || word === "question" || word === "blocked" ? word : undefined;
}

/** A settled run's verdict; none for a run that never finished normally. */
export function resultVerdict(result: { completedNormally: boolean; messages: Message[] }): Verdict | undefined {
	return result.completedNormally ? parseVerdict(getFinalOutput(result.messages)) : undefined;
}

/** ` · blocked` style suffix for header lines; empty without a verdict. */
export function verdictSuffix(verdict: Verdict | undefined): string {
	return verdict ? ` · ${verdict}` : "";
}
