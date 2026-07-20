import test from "node:test";
import assert from "node:assert/strict";
import { getUsageExtras } from "../src/providers/extras.js";
import { shouldShowWindow } from "../src/providers/windows.js";
import { getDefaultSettings } from "../src/settings-types.js";
import type { UsageSnapshot } from "../src/types.js";

function buildCopilotUsage(): UsageSnapshot {
	return {
		provider: "copilot",
		displayName: "GitHub Copilot",
		windows: [],
		requestsRemaining: 100,
		requestsEntitlement: 200,
	};
}

function buildGrokUsage(): UsageSnapshot {
	return {
		provider: "grok",
		displayName: "Grok",
		windows: [
			{ label: "Week", usedPercent: 10 },
			{ label: "Month", usedPercent: 20 },
		],
	};
}

test("copilot extras include multiplier and requests left", () => {
	const settings = getDefaultSettings();
	settings.providers.copilot.showMultiplier = true;
	settings.providers.copilot.showRequestsLeft = true;

	const extras = getUsageExtras(buildCopilotUsage(), settings, "GPT-4o");
	assert.equal(extras.length, 1);
	assert.ok(extras[0].label.includes("Model multiplier: 0x"));
	assert.ok(extras[0].label.includes("req. left"));
});

test("copilot extras respect toggle settings", () => {
	const settings = getDefaultSettings();
	settings.providers.copilot.showMultiplier = false;

	const extras = getUsageExtras(buildCopilotUsage(), settings, "GPT-4o");
	assert.equal(extras.length, 0);

	settings.providers.copilot.showMultiplier = true;
	settings.providers.copilot.showRequestsLeft = false;

	const withMultiplierOnly = getUsageExtras(buildCopilotUsage(), settings, "GPT-4o");
	assert.equal(withMultiplierOnly.length, 1);
	assert.ok(withMultiplierOnly[0].label.includes("Model multiplier: 0x"));
	assert.ok(!withMultiplierOnly[0].label.includes("req. left"));
});

test("Grok window visibility respects each toggle", () => {
	const settings = getDefaultSettings();
	const usage = buildGrokUsage();
	const [week, month] = usage.windows;

	assert.equal(shouldShowWindow(usage, week, settings), true);
	assert.equal(shouldShowWindow(usage, month, settings), true);

	settings.providers.grok.windows.showWeek = false;
	assert.equal(shouldShowWindow(usage, week, settings), false);
	assert.equal(shouldShowWindow(usage, month, settings), true);

	settings.providers.grok.windows.showMonth = false;
	assert.equal(shouldShowWindow(usage, month, settings), false);
});
