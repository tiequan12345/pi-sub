import test from "node:test";
import assert from "node:assert/strict";
import { PROVIDERS, type ProviderName } from "@marckrenn/pi-sub-shared";
import { getDefaultSettings, mergeSettings, SETTINGS_VERSION } from "../src/settings-types.js";

test("settings version is current", () => {
	assert.equal(getDefaultSettings().version, 4);
	assert.equal(SETTINGS_VERSION, 4);
});

test("mergeSettings appends new providers and removes duplicate order entries", () => {
	const loadedOrder = ["zai", "anthropic", "zai"] as ProviderName[];
	const settings = mergeSettings({ providerOrder: loadedOrder });

	assert.deepEqual(settings.providerOrder, [
		"zai",
		"anthropic",
		...PROVIDERS.filter((provider) => provider !== "zai" && provider !== "anthropic"),
	]);
});

test("mergeSettings preserves a fully customized provider order", () => {
	const order = ["grok", "codex", "zai", "anthropic", "copilot", "gemini", "antigravity", "kiro"] as ProviderName[];
	assert.deepEqual(mergeSettings({ providerOrder: order }).providerOrder, order);
});
