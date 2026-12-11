import { homedir } from "node:os";
import { join } from "node:path";

export const PROVIDER_ID = "qoder";
export const API_ID = "qoder-agent";
export const OPENAPI_BASE = "https://api.qoder.sh";
export const WEBSITE_BASE = "https://qoder.com";
export const COSY_VERSION = "1.1.110";
export const CLIENT_ID = "ecaf4a7a-5e5b-4659-9a95-7a1570012a41";
export const SOURCE_TYPE = "QwenCode";
export const REGION = "2";
export const AGENT_ID = "agent_common";
export const EXTENSION_DIR = join(homedir(), ".pi", "agent", "qoder");

export function normalizeToken(token: string): string {
	return token.trim().replace(/^Bearer\s+/i, "");
}

export function describeFailure(status: number, body: string): string {
	const text = body.trim();
	if (!text) return `Qoder request failed with HTTP ${status}`;
	try {
		const parsed = JSON.parse(text) as { message?: unknown; code?: unknown };
		const message = typeof parsed.message === "string" ? parsed.message : text;
		const code = parsed.code === undefined ? "" : ` (code ${String(parsed.code)})`;
		return `Qoder request failed with HTTP ${status}${code}: ${message}`;
	} catch {
		return `Qoder request failed with HTTP ${status}: ${text.slice(0, 300)}`;
	}
}
