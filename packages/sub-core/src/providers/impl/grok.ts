/**
 * Grok subscription usage provider.
 */

import type { Dependencies, RateWindow, UsageError, UsageSnapshot } from "../../types.js";
import { BaseProvider } from "../../provider.js";
import { apiError, fetchFailed, httpError, noCredentials, timeout } from "../../errors.js";
import { API_TIMEOUT_MS } from "../../config.js";
import { createTimeoutController, formatReset } from "../../utils.js";

const XAI_PROVIDER = "xai";
const DEFAULT_BASE_URL = "https://cli-chat-proxy.grok.com/v1";

interface MonthlyBillingConfig {
	monthlyLimit?: { val?: unknown };
	used?: { val?: unknown };
	billingPeriodEnd?: unknown;
}

interface WeeklyBillingConfig {
	currentPeriod?: { type?: unknown };
	creditUsagePercent?: unknown;
	billingPeriodEnd?: unknown;
}

interface BillingPayload<T> {
	config?: T;
}

function findOAuthModel(deps: Dependencies) {
	const registry = deps.modelRegistry;
	if (
		!registry
		|| typeof registry.getAll !== "function"
		|| typeof registry.isUsingOAuth !== "function"
		|| typeof registry.getApiKeyAndHeaders !== "function"
	) {
		return undefined;
	}

	const model = registry.getAll().find((candidate) => candidate?.provider === XAI_PROVIDER);
	return model && registry.isUsingOAuth(model) === true ? { registry, model } : undefined;
}

function hasOAuthCredential(deps: Dependencies): boolean {
	try {
		return Boolean(findOAuthModel(deps));
	} catch {
		return false;
	}
}

async function resolveToken(deps: Dependencies): Promise<{ token?: string; error?: UsageError }> {
	let oauthModel: ReturnType<typeof findOAuthModel>;
	try {
		oauthModel = findOAuthModel(deps);
	} catch {
		return { error: noCredentials() };
	}
	if (!oauthModel) return { error: noCredentials() };

	try {
		const auth = await oauthModel.registry.getApiKeyAndHeaders(oauthModel.model);
		if (!auth.ok) return { error: fetchFailed() };
		const token = auth.apiKey?.trim();
		return token ? { token } : { error: noCredentials() };
	} catch {
		return { error: fetchFailed() };
	}
}

function baseUrl(deps: Dependencies): string {
	const configured = [deps.env.PI_GROK_CLI_BASE_URL, deps.env.GROK_CLI_BASE_URL]
		.map((value) => value?.trim())
		.find((value): value is string => Boolean(value));
	return (configured || DEFAULT_BASE_URL).replace(/\/+$/, "");
}

function clampPercent(value: number): number {
	return Math.max(0, Math.min(100, value));
}

function parseDate(value: unknown): Date | undefined {
	if (typeof value !== "string" || value.trim().length === 0) return undefined;
	const date = new Date(value);
	return Number.isFinite(date.getTime()) ? date : undefined;
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

function monthlyWindow(config: MonthlyBillingConfig | undefined): RateWindow | undefined {
	const monthlyLimit = config?.monthlyLimit?.val;
	const used = config?.used?.val;
	const resetAt = parseDate(config?.billingPeriodEnd);
	if (!isFiniteNumber(monthlyLimit) || monthlyLimit <= 0 || !isFiniteNumber(used) || used < 0 || !resetAt) {
		return undefined;
	}

	return {
		label: "Month",
		usedPercent: clampPercent((used / monthlyLimit) * 100),
		resetDescription: formatReset(resetAt),
		resetAt: resetAt.toISOString(),
	};
}

function weeklyWindow(config: WeeklyBillingConfig | undefined): RateWindow | undefined {
	if (config?.currentPeriod?.type !== "USAGE_PERIOD_TYPE_WEEKLY") return undefined;
	const resetAt = parseDate(config.billingPeriodEnd);
	if (!resetAt) return undefined;

	const rawPercent = config.creditUsagePercent;
	if (rawPercent !== undefined && !isFiniteNumber(rawPercent)) return undefined;

	return {
		label: "Week",
		usedPercent: rawPercent === undefined ? 0 : clampPercent(rawPercent),
		resetDescription: formatReset(resetAt),
		resetAt: resetAt.toISOString(),
	};
}

function requestInit(token: string, signal: AbortSignal): RequestInit {
	return {
		method: "GET",
		headers: {
			Authorization: `Bearer ${token}`,
			"x-xai-token-auth": "xai-grok-cli",
			accept: "application/json",
		},
		signal,
	};
}

export class GrokProvider extends BaseProvider {
	readonly name = "grok" as const;
	readonly displayName = "Grok Plan";

	hasCredentials(deps: Dependencies): boolean {
		return hasOAuthCredential(deps);
	}

	async fetchUsage(deps: Dependencies): Promise<UsageSnapshot> {
		const resolved = await resolveToken(deps);
		if (!resolved.token) return this.emptySnapshot(resolved.error ?? noCredentials());

		const { controller, clear } = createTimeoutController(API_TIMEOUT_MS);
		try {
			const response = await deps.fetch(`${baseUrl(deps)}/billing`, requestInit(resolved.token, controller.signal));
			if (!response.ok) return this.emptySnapshot(httpError(response.status));

			let data: BillingPayload<MonthlyBillingConfig>;
			try {
				data = await response.json() as BillingPayload<MonthlyBillingConfig>;
			} catch {
				return this.emptySnapshot(apiError("Invalid billing response"));
			}

			const month = monthlyWindow(data?.config);
			if (!month) return this.emptySnapshot(apiError("Invalid monthly billing response"));

			const windows: RateWindow[] = [];
			try {
				const weeklyResponse = await deps.fetch(
					`${baseUrl(deps)}/billing?format=credits`,
					requestInit(resolved.token, controller.signal)
				);
				if (weeklyResponse.ok) {
					try {
						const payload = await weeklyResponse.json() as BillingPayload<WeeklyBillingConfig>;
						const weekly = weeklyWindow(payload.config);
						if (weekly) windows.push(weekly);
					} catch {
						// Weekly usage is optional.
					}
				}
			} catch {
				// Weekly usage is optional.
			}

			windows.push(month);
			return this.snapshot({ windows });
		} catch {
			return this.emptySnapshot(controller.signal.aborted ? timeout() : fetchFailed());
		} finally {
			clear();
		}
	}
}
