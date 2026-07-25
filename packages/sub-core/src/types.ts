/**
 * Core types for the sub-bar extension
 */

import type { ExecFileSyncOptionsWithStringEncoding } from "node:child_process";
import type { ModelRegistry } from "@earendil-works/pi-coding-agent";

export type {
	ProviderName,
	StatusIndicator,
	ProviderStatus,
	RateWindow,
	UsageSnapshot,
	UsageError,
	UsageErrorCode,
	ProviderUsageEntry,
	SubCoreState,
	SubCoreEvents,
} from "@marckrenn/pi-sub-shared";

export { PROVIDERS } from "@marckrenn/pi-sub-shared";

/**
 * Dependencies that can be injected for testing
 */
export interface Dependencies {
	fetch: typeof globalThis.fetch;
	readFile: (path: string) => string | undefined;
	fileExists: (path: string) => boolean;
	// Use static commands/args only (no user-controlled input).
	execFileSync: (file: string, args: string[], options?: ExecFileSyncOptionsWithStringEncoding) => string;
	homedir: () => string;
	agentDir: () => string;
	env: NodeJS.ProcessEnv;
	modelRegistry?: ModelRegistry;
	/**
	 * Ask a sibling extension (pi-codex-rotator) in-process for the currently
	 * selected Codex credential id. Resolves undefined when no extension answers.
	 * Optional; only wired in the live runtime.
	 */
	resolveActiveCodexCredential?: () => Promise<string | undefined>;
}
