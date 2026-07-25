/**
 * OpenAI Codex usage provider
 *
 * Credential resolution order:
 *   1. Explicit env overrides (OPENAI_CODEX_OAUTH_TOKEN, etc.)
 *   2. pi-codex-rotator's current credential id (in-process) -> read from its pool
 *   3. Canonical auth.json["openai-codex"] (skipping the rotator sentinel)
 *   4. Legacy ~/.codex/auth.json
 */

import * as path from "node:path";
import type { Dependencies, RateWindow, UsageSnapshot } from "../../types.js";
import { BaseProvider } from "../../provider.js";
import { noCredentials, fetchFailed, httpError } from "../../errors.js";
import { formatReset, createTimeoutController } from "../../utils.js";
import { API_TIMEOUT_MS } from "../../config.js";

/** Placeholder the rotator writes into auth.json["openai-codex"].access; not a real token. */
const ROTATOR_SENTINEL = "rotator-managed";
const ROTATOR_POOL_FILE = "codex-pool.json";

interface CodexCredential {
	accessToken: string;
	accountId?: string;
}

function isRealToken(value: unknown): boolean {
	return typeof value === "string" && value.trim().length > 0 && value !== ROTATOR_SENTINEL;
}

function envCredential(deps: Dependencies): CodexCredential | undefined {
	const accessToken = (
		deps.env.OPENAI_CODEX_OAUTH_TOKEN ||
		deps.env.OPENAI_CODEX_ACCESS_TOKEN ||
		deps.env.CODEX_OAUTH_TOKEN ||
		deps.env.CODEX_ACCESS_TOKEN
	)?.trim();
	if (!accessToken) return undefined;
	const accountId = (deps.env.OPENAI_CODEX_ACCOUNT_ID || deps.env.CHATGPT_ACCOUNT_ID)?.trim();
	return { accessToken, accountId: accountId || undefined };
}

interface PoolFile {
	version?: number;
	credentials?: Array<{ credentialId?: string; access?: string; accountId?: string }>;
}

function readPool(deps: Dependencies): PoolFile | undefined {
	const poolPath = path.join(deps.agentDir(), ROTATOR_POOL_FILE);
	try {
		if (!deps.fileExists(poolPath)) return undefined;
		return JSON.parse(deps.readFile(poolPath) ?? "{}") as PoolFile;
	} catch {
		return undefined;
	}
}

function credentialById(deps: Dependencies, credentialId: string): CodexCredential | undefined {
	const pool = readPool(deps);
	const entry = pool?.credentials?.find((item) => item?.credentialId === credentialId);
	if (entry && isRealToken(entry.access)) {
		return { accessToken: entry.access!, accountId: entry.accountId };
	}
	return undefined;
}

function canonicalCredential(deps: Dependencies): CodexCredential | undefined {
	const authPath = path.join(deps.agentDir(), "auth.json");
	try {
		if (!deps.fileExists(authPath)) return undefined;
		const data = JSON.parse(deps.readFile(authPath) ?? "{}");
		const cred = data?.["openai-codex"];
		if (isRealToken(cred?.access)) {
			return { accessToken: cred.access, accountId: cred.accountId };
		}
	} catch {
		// Ignore parse errors
	}
	return undefined;
}

function legacyCredential(deps: Dependencies): CodexCredential | undefined {
	const codexHome = deps.env.CODEX_HOME || path.join(deps.homedir(), ".codex");
	const authPath = path.join(codexHome, "auth.json");
	try {
		if (!deps.fileExists(authPath)) return undefined;
		const data = JSON.parse(deps.readFile(authPath) ?? "{}");
		if (data.OPENAI_API_KEY) {
			return { accessToken: data.OPENAI_API_KEY };
		} else if (data.tokens?.access_token) {
			return {
				accessToken: data.tokens.access_token,
				accountId: data.tokens.account_id,
			};
		}
	} catch {
		// Ignore parse errors
	}
	return undefined;
}

async function resolveRotatorCredentialId(deps: Dependencies): Promise<string | undefined> {
	if (!deps.resolveActiveCodexCredential) return undefined;
	try {
		return await deps.resolveActiveCodexCredential();
	} catch {
		return undefined;
	}
}

async function loadCodexCredentials(deps: Dependencies): Promise<CodexCredential | undefined> {
	const env = envCredential(deps);
	if (env) return env;

	const credentialId = await resolveRotatorCredentialId(deps);
	if (credentialId) {
		const cred = credentialById(deps, credentialId);
		if (cred) return cred;
	}

	const canonical = canonicalCredential(deps);
	if (canonical) return canonical;

	return legacyCredential(deps);
}

function anyCredentialPresent(deps: Dependencies): boolean {
	if (envCredential(deps)) return true;
	const pool = readPool(deps);
	if (pool?.credentials?.some((item) => isRealToken(item?.access))) return true;
	if (canonicalCredential(deps)) return true;
	if (legacyCredential(deps)) return true;
	return false;
}

interface CodexRateWindow {
	reset_at?: number;
	limit_window_seconds?: number;
	used_percent?: number;
}

interface CodexRateLimit {
	primary_window?: CodexRateWindow;
	secondary_window?: CodexRateWindow;
}

interface CodexAdditionalRateLimit {
	limit_name?: string;
	metered_feature?: string;
	rate_limit?: CodexRateLimit;
}

function getWindowLabel(windowSeconds?: number, fallbackWindowSeconds?: number): string {
	const safeWindowSeconds =
		typeof windowSeconds === "number" && windowSeconds > 0
			? windowSeconds
			: typeof fallbackWindowSeconds === "number" && fallbackWindowSeconds > 0
				? fallbackWindowSeconds
				: 0;
	if (!safeWindowSeconds) {
		return "0h";
	}
	const windowHours = Math.round(safeWindowSeconds / 3600);
	if (windowHours >= 144) return "Week";
	if (windowHours >= 24) return "Day";
	return `${windowHours}h`;
}

function pushWindow(
	windows: RateWindow[],
	prefix: string | undefined,
	window: CodexRateWindow | undefined,
	fallbackWindowSeconds?: number
): void {
	if (!window) return;
	const resetDate = window.reset_at ? new Date(window.reset_at * 1000) : undefined;
	const label = getWindowLabel(window.limit_window_seconds, fallbackWindowSeconds);
	const windowLabel = prefix ? `${prefix} ${label}` : label;
	windows.push({
		label: windowLabel,
		usedPercent: window.used_percent || 0,
		resetDescription: resetDate ? formatReset(resetDate) : undefined,
		resetAt: resetDate?.toISOString(),
	});
}

function addRateWindows(windows: RateWindow[], rateLimit: CodexRateLimit | undefined, prefix?: string): void {
	pushWindow(windows, prefix, rateLimit?.primary_window, 10800);
	pushWindow(windows, prefix, rateLimit?.secondary_window, 86400);
}

export class CodexProvider extends BaseProvider {
	readonly name = "codex" as const;
	readonly displayName = "Codex Plan";

	hasCredentials(deps: Dependencies): boolean {
		return anyCredentialPresent(deps);
	}

	async fetchUsage(deps: Dependencies): Promise<UsageSnapshot> {
		const credentials = await loadCodexCredentials(deps);
		const accessToken = credentials?.accessToken;
		const accountId = credentials?.accountId;
		if (!accessToken) {
			return this.emptySnapshot(noCredentials());
		}

		const { controller, clear } = createTimeoutController(API_TIMEOUT_MS);

		try {
			const headers: Record<string, string> = {
				Authorization: `Bearer ${accessToken}`,
				Accept: "application/json",
			};
			if (accountId) {
				headers["ChatGPT-Account-Id"] = accountId;
			}

			const res = await deps.fetch("https://chatgpt.com/backend-api/wham/usage", {
				headers,
				signal: controller.signal,
			});
			clear();

			if (!res.ok) {
				return this.emptySnapshot(httpError(res.status));
			}

			const data = (await res.json()) as {
				rate_limit?: CodexRateLimit;
				additional_rate_limits?: CodexAdditionalRateLimit[];
			};

			const windows: RateWindow[] = [];
			addRateWindows(windows, data.rate_limit);

			if (Array.isArray(data.additional_rate_limits)) {
				for (const entry of data.additional_rate_limits) {
					if (!entry || typeof entry !== "object") continue;
					const prefix =
						typeof entry.limit_name === "string" && entry.limit_name.trim().length > 0
							? entry.limit_name.trim()
							: typeof entry.metered_feature === "string" && entry.metered_feature.trim().length > 0
								? entry.metered_feature.trim()
								: "Additional";
					addRateWindows(windows, entry.rate_limit, prefix);
				}
			}

			return this.snapshot({ windows });
		} catch {
			clear();
			return this.emptySnapshot(fetchFailed());
		}

	}
}
