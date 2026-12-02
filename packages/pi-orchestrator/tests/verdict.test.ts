/** Report verdict (done / question / blocked) parsing and its result header. */
import { test } from "node:test";
import assert from "node:assert/strict";

import { parseVerdict, resultVerdict, verdictSuffix } from "../src/verdict.ts";

test("parseVerdict: first word, case- and markdown-insensitive", () => {
	assert.equal(parseVerdict("done\n\n## Completed\n…"), "done");
	assert.equal(parseVerdict("  **Blocked**: build fails"), "blocked");
	assert.equal(parseVerdict("## Question\nWhich DB?"), "question");
	assert.equal(parseVerdict("`done`"), "done");
});

test("parseVerdict: no verdict word, no verdict", () => {
	assert.equal(parseVerdict("## Completed\nAll good"), undefined);
	assert.equal(parseVerdict("doneness is subjective"), undefined);
	assert.equal(parseVerdict(""), undefined);
	assert.equal(parseVerdict(undefined), undefined);
});

test("resultVerdict: only a normally completed run carries one", () => {
	const messages = [{ role: "assistant", content: [{ type: "text", text: "blocked\nno creds" }] }] as any;
	assert.equal(resultVerdict({ completedNormally: true, messages }), "blocked");
	assert.equal(resultVerdict({ completedNormally: false, messages }), undefined);
	assert.equal(verdictSuffix("blocked"), " · blocked");
	assert.equal(verdictSuffix(undefined), "");
});
