/**
 * `present`: show the user a local image inline in the transcript.
 * The result carries only `details.path`; details are UI-only, so the model
 * receives one line and the image stays out of the context and the session
 * file. renderResult reads the file when it draws. pi-compact-tools lifts the
 * result into a top-level row of its card.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getCellDimensions, getImageDimensions, hyperlink, Image, Text } from "@earendil-works/pi-tui";
import type { Component } from "@earendil-works/pi-tui";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Type } from "typebox";

const MAX_BYTES = 20_000_000;

const SIGNATURES: Array<[mime: string, test: (b: Buffer) => boolean]> = [
	["image/png", (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
	["image/jpeg", (b) => b[0] === 0xff && b[1] === 0xd8],
	["image/gif", (b) => b.subarray(0, 3).toString("latin1") === "GIF"],
	["image/webp", (b) => b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP"],
];

/** Read a file as an image; the mime comes from magic bytes, never the extension. */
export function loadImage(path: string): { data: string; mimeType: string } | { error: string } {
	try {
		const stat = statSync(path);
		if (!stat.isFile()) return { error: "not a file" };
		if (stat.size > MAX_BYTES) return { error: `too large (${stat.size} bytes)` };
	} catch {
		return { error: "file not found" };
	}
	const buf = readFileSync(path);
	const mimeType = SIGNATURES.find(([, test]) => test(buf))?.[0];
	return mimeType ? { data: buf.toString("base64"), mimeType } : { error: "not a PNG, JPEG, GIF or WebP image" };
}

type Details = { path?: string };
const PATH = Symbol("present.path");

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "present",
		label: "Present",
		description:
			"Show the user a local image inline in the terminal (screenshot, diagram, chart). " +
			"The image never enters your context. Use it instead of only naming the path when the user should see the image.",
		parameters: Type.Object({
			path: Type.String({ description: "Path to a PNG, JPEG, GIF or WebP file; relative to cwd, ~ allowed" }),
		}),
		async execute(_id, params: { path: string }, _signal, _onUpdate, ctx) {
			const raw = params.path.startsWith("~/") ? resolve(homedir(), params.path.slice(2)) : params.path;
			const path = resolve(ctx.cwd, raw);
			const image = loadImage(path);
			if ("error" in image) throw new Error(`Cannot present ${path}: ${image.error}`);
			if (ctx.mode !== "tui") return { content: [{ type: "text", text: `No terminal UI; give the user the path: ${path}` }], details: {} };
			return { content: [{ type: "text", text: `Shown to the user: ${path}` }], details: { path } satisfies Details };
		},
		renderResult(result, _options, theme, context) {
			const path = (result.details as Details | undefined)?.path;
			const text = result.content.map((c) => c.type === "text" ? c.text : "").join("");
			if (!path || context.isError) return new Text(theme.fg(context.isError ? "error" : "dim", text), 0, 0);
			const last = context.lastComponent as (Component & { [PATH]?: string }) | undefined;
			if (last?.[PATH] === path) return last;
			const link = hyperlink(path, pathToFileURL(path).href);
			const image = loadImage(path);
			let view: Component & { [PATH]?: string };
			if ("error" in image || !context.showImages) {
				view = new Text(theme.fg("dim", `${link} (${"error" in image ? image.error : "images are turned off"})`), 0, 0);
			} else {
				const size = getImageDimensions(image.data, image.mimeType);
				// Image fits to the available columns; cap at natural width to avoid upscaling.
				const natural = size ? Math.max(1, Math.floor(size.widthPx / getCellDimensions().widthPx)) : 60;
				view = new Image(image.data, image.mimeType, { fallbackColor: (s) => theme.fg("dim", s) }, {
					maxWidthCells: Math.min(natural, pi.getSettings().terminal?.imageWidthCells ?? natural),
					maxHeightCells: Number.MAX_SAFE_INTEGER,
				}, size ?? undefined);
			}
			view[PATH] = path;
			return view;
		},
	});
}
