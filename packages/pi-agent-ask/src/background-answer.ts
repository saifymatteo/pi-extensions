import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import {
	Box,
	type Component,
	Text,
	truncateToWidth,
} from "@earendil-works/pi-tui";
import { answerBlocks } from "./answer-lines.ts";
import { successfulResponse } from "./ask-tool-helpers.ts";
import {
	ASK_ANSWER_MESSAGE,
	type QueuedAnswer,
} from "./background-ask-state.ts";
import { renderResultText } from "./result.ts";

/** Keep background answers understandable without the original tool call in context. */
export function formatQueuedAnswer(answer: QueuedAnswer): string {
	const result = answer.result;
	const header = `Background answer [${answer.requestId}]${result?.title ? ` — ${result.title}` : ""}:`;
	if (!result) {
		return `${header}\nQuestion form failed: ${answer.error}`;
	}
	const questions = result.questions.map(
		(question) => `- [${question.id}] ${question.label}: ${question.prompt}`
	);
	const summary = successfulResponse({
		...result,
		questions: result.questions.map((question) => ({
			...question,
			label: `${question.label} [${question.id}]`,
		})),
	}).content[0].text;
	return `${header}\nQuestions:\n${questions.join("\n")}\nResponse:\n${summary}`;
}

/** Render the user-facing card without transport names or correlation IDs. */
export function renderBackgroundAnswer(
	answer: QueuedAnswer,
	theme: Pick<Theme, "fg" | "bg" | "bold">,
	outputPad: number
): Box {
	const box = new Box(outputPad, 1, (text) =>
		theme.bg("customMessageBg", text)
	);
	box.addChild(answerCard(answer, theme));
	return box;
}

/** Header plus numbered answers; shared by the async message and wait_for_answers. */
export function answerCard(
	answer: QueuedAnswer,
	theme: Pick<Theme, "fg" | "bold">
): Component {
	const status = answerStatus(answer);
	const title = answer.result?.title;
	// Same header shape as bg-bash and orchestrator result rows.
	const header =
		`${theme.fg(status.color, status.icon)} ${theme.fg("toolTitle", theme.bold(status.text))}` +
		(title ? theme.fg("dim", ` · ${title}`) : "");
	const card = new Box(0, 0);
	card.addChild({
		render: (width) => [truncateToWidth(header, width, "…"), ""],
		invalidate: () => undefined,
	});
	card.addChild(answerBody(answer, theme));
	return card;
}

function answerStatus(answer: QueuedAnswer): {
	color: "error" | "warning" | "success";
	icon: string;
	text: string;
} {
	if (!answer.result || answer.result.error) {
		return { color: "error", icon: "✗", text: "Question form failed" };
	}
	if (answer.result.cancelled) {
		return { color: "warning", icon: "?", text: "Questions cancelled" };
	}
	if (answer.result.mode === "elaborate") {
		return { color: "warning", icon: "?", text: "Clarification requested" };
	}
	return { color: "success", icon: "✓", text: "Answers received" };
}

function answerBody(
	answer: QueuedAnswer,
	theme: Pick<Theme, "fg" | "bold">
): Component {
	const result = answer.result;
	if (result && !result.error && !result.cancelled && result.mode === "submit") {
		return answerBlocks(result, answer.options ?? {}, theme);
	}
	const text = !result
		? theme.fg("error", answer.error ?? "No form result available.")
		: result.error
			? theme.fg("error", successfulResponse(result).content[0].text)
			: result.cancelled
				? theme.fg("muted", "No approval given.")
				: theme.fg("toolOutput", renderResultText(result));
	return new Text(text, 0, 0);
}

/** Give asynchronous answer messages their own transcript renderer. */
export function registerBackgroundAnswerRenderer(pi: ExtensionAPI): void {
	pi.registerMessageRenderer<QueuedAnswer>(
		ASK_ANSWER_MESSAGE,
		(message, { outputPad }, theme) =>
			message.details
				? renderBackgroundAnswer(message.details, theme, outputPad)
				: undefined
	);
}
