import type { Theme } from "@earendil-works/pi-coding-agent";
import {
	Box,
	type Component,
	getImageDimensions,
	Image,
	truncateToWidth,
} from "@earendil-works/pi-tui";
import { answerImages, type ImageNumbers } from "./images.ts";
import { isResultAnswerCommitted } from "./state/answers.ts";
import type { AskImage, AskResult, AskResultAnswer } from "./types.ts";
import { pushSavedNote, pushWrappedText } from "./ui/render-helpers.ts";
import { toReviewQuestionModel } from "./ui/view-models/review.ts";

type CardTheme = Pick<Theme, "fg" | "bold">;

/** Option labels per question id; absent for answers saved before options were recorded. */
export type QuestionOptions = Record<string, string[]>;

/** Option labels from ask_user params, keyed by question id. */
export function optionLabels(params: unknown): QuestionOptions {
	const questions = (params as { questions?: unknown })?.questions;
	if (!Array.isArray(questions)) return {};
	return Object.fromEntries(
		questions.flatMap((question) =>
			typeof question?.id === "string" && Array.isArray(question.options)
				? [[question.id, question.options.map((option: { label?: unknown }) => String(option?.label ?? ""))]]
				: []
		)
	);
}

/**
 * Submitted answers as numbered blocks, each followed by its own pictures:
 *   1. <prompt>
 *      ○ <option>  (● when selected)
 *      ❯ <answer> [Image #1]   (only text no ● row shows: a custom answer or "unanswered")
 *        Note <note>           (labelled with its option unless it is the one chosen)
 *      ▸  Image #1 · W×H · click to view
 */
export function answerBlocks(
	result: AskResult,
	options: QuestionOptions,
	theme: CardTheme
): Component {
	// Number images across the whole form, top to bottom as the card shows them.
	const numbers = new Map<string, number>();
	const imagesOf = result.questions.map((question) =>
		answerImages(result.answers[question.id]).filter(
			(image) => !numbers.has(image.id) && !!numbers.set(image.id, numbers.size + 1)
		)
	);
	// A zero-padding Box routes each click to the row under the pointer.
	const box = new Box(0, 0);
	result.questions.forEach((question, index) => {
		box.addChild({
			render: (width) => questionLines(result, index, options, numbers, theme, width),
			invalidate: () => undefined,
		});
		for (const image of imagesOf[index]) {
			box.addChild(new AnswerImageRow(image, numbers.get(image.id) ?? 0, theme));
		}
	});
	if (result.questions.some((question) => question.presentedType && question.presentedType !== question.type)) {
		box.addChild({
			render: (width) => ["", truncateToWidth(theme.fg("dim", "Note: Some questions were presented as multi-select by user preference."), width)],
			invalidate: () => undefined,
		});
	}
	return box;
}

function questionLines(
	result: AskResult,
	index: number,
	options: QuestionOptions,
	numbers: ImageNumbers,
	theme: CardTheme,
	width: number
): string[] {
	const question = result.questions[index];
	const lines: string[] = index > 0 ? [""] : [];
	const number = `${index + 1}. `;
	pushWrappedText(lines, question.prompt, width, theme, "text", theme.fg("accent", theme.bold(number)), " ".repeat(number.length));

	const response: AskResultAnswer | undefined = result.answers[question.id];
	const answered = !!response && isResultAnswerCommitted(response);
	const model = toReviewQuestionModel(question.prompt, answered ? response : undefined, numbers);
	const chosen = new Set(response?.labels ?? []);
	const listed = new Set(options[question.id] ?? []);
	for (const label of listed) {
		const selected = chosen.has(label);
		const color = selected ? "success" : "dim";
		pushWrappedText(lines, label, width, theme, color, `   ${theme.fg(color, selected ? "●" : "○")} `, "     ");
	}

	// A ● row already shows a chosen option; ❯ carries only what no row shows.
	const marked = answered && [...chosen].some((label) => listed.has(label));
	const unlisted = model.selections
		? model.selections.map((selection) => selection.label).filter((label) => !listed.has(label)).join(", ")
		: model.answerText;
	const answer = answered && !(model.answerText && listed.has(model.answerText)) ? unlisted ?? "" : "";
	if (answer) {
		pushWrappedText(lines, answer, width, theme, "success", `   ${theme.fg("accent", "❯")} `, "     ");
	} else if (!marked) {
		lines.push(truncateToWidth(`   ${theme.fg("accent", "❯")} ${theme.fg("dim", "unanswered")}`, width));
	}

	// A note on the one chosen option needs no label: its ● row is the only one.
	const onlyChoice = chosen.size === 1 && marked;
	const notes = [
		...(model.selections ?? []).flatMap((selection) => (selection.note
			? [{ label: onlyChoice && listed.has(selection.label) ? undefined : selection.label, note: selection.note }]
			: [])),
		...(model.extraOptionNotes ?? []),
	];
	for (const { label, note } of notes) pushSavedNote({ lines, note, width, theme, indent: "     ", label });
	const questionNote = answered
		? model.note
		: toReviewQuestionModel(question.prompt, response, numbers).note;
	if (questionNote) pushSavedNote({ lines, note: questionNote, width, theme, indent: "     " });
	return lines;
}

// Open pictures, keyed by the saved image object: pi rebuilds custom
// messages on Ctrl+O and theme changes, and an open picture stays open.
const openImages = new WeakSet<AskImage>();

/** A pasted picture: one folded row; a click opens the picture below it. */
class AnswerImageRow implements Component {
	private preview?: Image;
	private readonly dimensions: ReturnType<typeof getImageDimensions>;
	private readonly image: AskImage;
	private readonly number: number;
	private readonly theme: CardTheme;

	constructor(image: AskImage, number: number, theme: CardTheme) {
		this.image = image;
		this.number = number;
		this.theme = theme;
		this.dimensions = getImageDimensions(image.data, image.mimeType);
	}

	handleMouse(event: { type?: string; button?: string }) {
		if (event.type !== "click" || event.button !== "left") return undefined;
		if (openImages.has(this.image)) openImages.delete(this.image);
		else openImages.add(this.image);
		return { handled: true };
	}

	invalidate(): void {
		this.preview?.invalidate();
	}

	render(width: number): string[] {
		const theme = this.theme;
		const open = openImages.has(this.image);
		const size = this.dimensions ? ` · ${this.dimensions.widthPx}×${this.dimensions.heightPx}` : "";
		// Column 3 lines the row up with the "❯" answer rows above it.
		// nf-fa-caret_down / caret_right and nf-oct-image, as in compact-tools image rows.
		const header =
			"   " +
			theme.fg("warning", theme.bold(open ? "\uf0d7" : "\uf0da")) +
			` ${theme.fg("accent", "\uf4e5")} ` +
			theme.fg("toolTitle", theme.bold(`Image #${this.number}`)) +
			theme.fg("dim", `${size}${open ? "" : " · click to view"}`);
		const lines = [truncateToWidth(header, width, "…")];
		if (!open) return lines;
		this.preview ??= new Image(
			this.image.data,
			this.image.mimeType,
			{ fallbackColor: (text: string) => theme.fg("dim", text) },
			{ maxWidthCells: 60 },
			this.dimensions ?? undefined
		);
		return [...lines, ...this.preview.render(width)];
	}
}
