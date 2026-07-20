import test from "node:test";
import assert from "node:assert/strict";
import { detectProviderFromModel } from "../src/providers/detection.js";


test("detectProviderFromModel prefers provider tokens over model tokens", () => {
	const provider = detectProviderFromModel({ provider: "OpenAI", id: "claude-3-opus" });
	assert.equal(provider, "codex");
});

test("detectProviderFromModel is case-insensitive", () => {
	const provider = detectProviderFromModel({ provider: "GITHUB", id: "copilot" });
	assert.equal(provider, "copilot");
});

test("detectProviderFromModel falls back to model tokens", () => {
	const provider = detectProviderFromModel({ id: "claude-3.5-sonnet" });
	assert.equal(provider, "anthropic");
});

test("detectProviderFromModel handles overlapping provider tokens", () => {
	const provider = detectProviderFromModel({ provider: "z.ai", id: "model" });
	assert.equal(provider, "zai");
});

test("detectProviderFromModel detects xAI as Grok", () => {
	assert.equal(detectProviderFromModel({ provider: "xAI", id: "model" }), "grok");
	assert.equal(detectProviderFromModel({ provider: "grok", id: "model" }), "grok");
	assert.equal(detectProviderFromModel({ id: "grok-code" }), "grok");
});

test("detectProviderFromModel keeps zai separate from xAI", () => {
	assert.equal(detectProviderFromModel({ provider: "zai", id: "model" }), "zai");
	assert.equal(detectProviderFromModel({ provider: "z.ai", id: "model" }), "zai");
});
