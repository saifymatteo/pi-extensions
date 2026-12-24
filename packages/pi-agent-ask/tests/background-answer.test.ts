import assert from "node:assert/strict";
import test from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import {
	formatQueuedAnswer,
	renderBackgroundAnswer,
} from "../src/background-answer.ts";
import type { QueuedAnswer } from "../src/background-ask-state.ts";
import { registerWaitForAnswersTool } from "../src/wait-for-answers-tool.ts";

const answer: QueuedAnswer = {
	requestId: "call_long-technical-id",
	result: {
		title: "Browser test",
		cancelled: false,
		mode: "submit",
		questions: [
			{
				id: "source",
				label: "Choice",
				prompt: "Where should the test run?",
				type: "single",
			},
			{
				id: "limit",
				label: "Choice",
				prompt: "How many rows should we show?",
				type: "single",
			},
		],
		answers: {
			source: {
				values: ["browser"],
				labels: ["Agent browser"],
				indices: [1],
				note: "Use the test page",
			},
			limit: {
				values: [],
				labels: ["800, adjustable"],
				indices: [],
				customText: "800, adjustable",
			},
		},
	},
	options: { source: ["Agent browser", "Local test"] },
};
const theme = {
	fg: (_color: string, text: string) => text,
	bg: (_color: string, text: string) => text,
	bold: (text: string) => text,
};

function rendered(value: QueuedAnswer, width = 80): string[] {
	return renderBackgroundAnswer(value, theme, 1).render(width);
}

test("background context links full questions and answers even with duplicate labels", () => {
	const text = formatQueuedAnswer(answer);
	assert(text.includes(`Background answer [${answer.requestId}]`));
	assert(text.includes("Browser test"));
	assert(text.includes("[source] Choice: Where should the test run?"));
	assert(text.includes("[limit] Choice: How many rows should we show?"));
	assert(text.includes("Choice [source]: Agent browser"));
	assert(text.includes("Choice [limit]: 800, adjustable"));
	assert(text.includes("Use the test page"));
});

test("background card shows question-answer pairs without internal identifiers", () => {
	const text = rendered(answer).join("\n");
	assert(text.includes("Answers received"));
	assert(text.includes("Browser test"));
	assert(text.includes("Where should the test run?"));
	assert(text.includes("Agent browser"));
	assert(text.includes("How many rows should we show?"));
	assert(text.includes("800, adjustable"));
	assert(text.includes("Use the test page"));
	assert(!text.includes(answer.requestId));
	assert(!text.includes("────────────────"));
	assert(text.includes("1. Where should the test run?"));
	assert(text.includes("● Agent browser"));
	assert(text.includes("○ Local test"));
	assert(!text.includes("❯ Agent browser"), "the ● row already shows a chosen option");
	assert(text.includes("2. How many rows should we show?"));
	assert(text.includes("❯ 800, adjustable"));
	assert(!text.includes("Answer:"));
	assert(!text.includes("☰ Review"));
	assert(!text.includes("Submit"));
	assert(!text.includes("Cancel"));
	assert(!text.includes("ask:background-answer"));
	assert(!text.includes("[source]"));
	for (const width of [24, 40, 80]) {
		assert(
			rendered(answer, width).every((line) => visibleWidth(line) <= width)
		);
	}
});

test("unanswered questions stay visible and clarification keeps the committed answer", () => {
	assert(answer.result);
	const empty = { ...answer, result: { ...answer.result, answers: {} } };
	assert(rendered(empty).join("\n").includes("❯ unanswered"));
	assert(formatQueuedAnswer(empty).includes("Choice [limit]: (no answer)"));
	const elaborate = {
		...answer,
		result: { ...answer.result, mode: "elaborate" as const },
	};
	const text = rendered(elaborate).join("\n");
	assert(text.includes("Clarification requested"));
	assert(text.includes("Agent browser"));
	assert(text.includes("Where should the test run?"));
	assert(!text.includes("Answers received"));
});

test("review style keeps multi-select option notes and unanswered question notes", () => {
	assert(answer.result);
	const multiple = {
		...answer,
		result: {
			...answer.result,
			answers: {
				source: {
					values: ["browser", "local"],
					labels: ["Agent browser", "Local test"],
					indices: [1, 2],
					optionNotes: { browser: "Use the browser page" },
				},
			},
		},
	};
	const text = rendered(multiple).join("\n");
	assert(!text.includes("❯ Agent browser"), "every choice has its ● row");
	assert(text.includes("● Agent browser"));
	assert(text.includes("● Local test"));
	assert(text.includes("Agent browser Note: Use the browser page"), "several choices: a note names its option");
	const noteOnly = {
		...answer,
		result: {
			...answer.result,
			answers: {
				source: {
					values: [],
					labels: [],
					indices: [],
					note: "Explain the available sources",
				},
			},
		},
	};
	const noteText = rendered(noteOnly).join("\n");
	assert(noteText.includes("❯ unanswered"));
	assert(noteText.includes("Explain the available sources"));
});

test("cancelled and failed forms are not rendered as received answers", () => {
	assert(answer.result);
	const cancelled = {
		...answer,
		result: { ...answer.result, cancelled: true, answers: {} },
	};
	assert(rendered(cancelled).join("\n").includes("Questions cancelled"));
	assert(!rendered(cancelled).join("\n").includes("Answers received"));
	assert(formatQueuedAnswer(cancelled).includes("Where should the test run?"));
	const failed = { requestId: answer.requestId, error: "Surface unavailable" };
	assert(rendered(failed).join("\n").includes("Question form failed"));
	assert(rendered(failed).join("\n").includes("Surface unavailable"));
	assert(formatQueuedAnswer(failed).includes("Surface unavailable"));
});

test("answers saved before options were recorded still render", () => {
	const text = rendered({ ...answer, options: undefined }).join("\n");
	assert(text.includes("❯ Agent browser"));
	assert(!text.includes("○"));
});

test("wait_for_answers shows the same answer card as the async message", () => {
	let tool: { renderResult: (result: unknown, options: unknown, theme: unknown) => { render(width: number): readonly string[] } } | undefined;
	registerWaitForAnswersTool({ registerTool: (t: never) => { tool = t; } } as never, {} as never);
	assert(tool);
	const result = { content: [{ type: "text", text: "raw" }], details: { status: "complete", requestIds: [answer.requestId], results: [answer] } };
	const text = tool.renderResult(result, {}, theme).render(80).join("\n");
	assert(text.includes("✓ Answers received · Browser test"));
	assert(text.includes("● Agent browser"));
	assert(!text.includes("raw"));
});

test("pasted pictures sit under their own question, numbered like their markers", () => {
	assert(answer.result);
	const png =
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
	const picture = (id: string) => ({ id, mimeType: "image/png", data: png });
	const withPictures: QueuedAnswer = {
		...answer,
		result: {
			...answer.result,
			answers: {
				source: { ...answer.result.answers.source, noteImages: [picture("a")] },
				limit: { ...answer.result.answers.limit, customImages: [picture("b"), picture("c")] },
			},
		},
	};
	const box = renderBackgroundAnswer(withPictures, theme, 1);
	const folded = box.render(80);
	const at = (text: string) => folded.findIndex((line) => line.includes(text));
	// Question 1's picture sits between question 1 and question 2.
	assert(at("Use the test page [Image #1]") < at("Image #1 · "));
	assert(at("Image #1 · ") < at("2. How many rows"));
	// Question 2's pictures follow its answer, numbered on from question 1.
	assert(at("❯ 800, adjustable [Images #2, #3]") < at("Image #2 · "));
	assert(at("Image #2 · ") < at("Image #3 · "));
	const row = at("Image #1 · ");
	assert(folded[row].includes("click to view"));
	// Lines up with the "❯" answer rows (column 3 inside the padding).
	const answerColumn = folded.find((line) => line.includes("❯"))?.indexOf("❯");
	assert.equal(folded[row].search(/\S/), answerColumn);
	box.handleMouse({ type: "click", button: "left", x: 3, y: row, width: 80, height: folded.length } as never);
	const opened = box.render(80);
	assert(!opened[row].includes("click to view"));
	assert(opened.length > folded.length);
	// Pi rebuilds custom messages on Ctrl+O: the picture stays open.
	assert(!renderBackgroundAnswer(withPictures, theme, 1).render(80)[row].includes("click to view"));
	assert(rendered(answer).every((line) => !line.includes("Image #")));
});

test("image numbers run top to bottom: option notes before the question note", () => {
	assert(answer.result);
	const png =
		"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
	const picture = (id: string) => ({ id, mimeType: "image/png", data: png });
	const both: QueuedAnswer = {
		...answer,
		result: {
			...answer.result,
			answers: {
				source: {
					...answer.result.answers.source,
					noteImages: [picture("question")],
					optionNotes: { browser: "see" },
					optionNoteImages: { browser: [picture("option")] },
				},
			},
		},
	};
	const lines = rendered(both);
	const at = (text: string) => lines.findIndex((line) => line.includes(text));
	assert(at("[Image #1]") < at("[Image #2]"));
	assert(at("Image #1 · ") < at("Image #2 · "));
});

test("a note on the one chosen option drops the repeated label", () => {
	assert(answer.result);
	const noted: QueuedAnswer = {
		...answer,
		result: {
			...answer.result,
			answers: { source: { ...answer.result.answers.source, note: undefined, optionNotes: { browser: "Use the browser page" } } },
		},
	};
	const lines = rendered(noted);
	const note = lines.find((line) => line.includes("Use the browser page"));
	assert(note, lines.join("\n"));
	assert(!note.includes("Agent browser"), note);
	assert(note.includes("Note:"), note);
});
