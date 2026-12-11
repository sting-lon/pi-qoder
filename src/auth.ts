import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { OAuthCredential, ProviderAuthInteraction } from "@earendil-works/pi-ai";
import { CLIENT_ID, OPENAPI_BASE, REGION, SOURCE_TYPE, WEBSITE_BASE, normalizeToken } from "./qoder.ts";

export interface QoderUser {
	id: string;
}

const POLL_INTERVAL_MS = 2500;
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const PENDING_STATUS = 404;
const DEFAULT_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

function base64url(buffer: Buffer): string {
	return buffer.toString("base64").replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function regionHeaders(): Record<string, string> {
	return { Accept: "application/json", "X-Qoder-Region": REGION };
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new Error("Login cancelled"));
			return;
		}
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			reject(new Error("Login cancelled"));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

function stringField(payload: Record<string, unknown>, ...names: string[]): string | undefined {
	for (const name of names) {
		const value = payload[name];
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return undefined;
}

function expiryOf(payload: Record<string, unknown>): number {
	if (typeof payload.expires_at === "string") {
		const parsed = Date.parse(payload.expires_at);
		if (Number.isFinite(parsed)) return parsed;
	}
	if (typeof payload.expires_in === "number" && Number.isFinite(payload.expires_in)) {
		return Date.now() + payload.expires_in * 1000;
	}
	return Date.now() + DEFAULT_LIFETIME_MS;
}

export async function loginQoder(interaction: ProviderAuthInteraction): Promise<OAuthCredential> {
	interaction.signal.throwIfAborted();
	const verifier = base64url(randomBytes(32));
	const challenge = base64url(createHash("sha256").update(verifier).digest());
	const nonce = randomUUID();

	interaction.notify({
		type: "auth_url",
		url: `${WEBSITE_BASE}/device/selectAccounts?${new URLSearchParams({
			sourceType: SOURCE_TYPE,
			challenge,
			challenge_method: "S256",
			nonce,
			client_id: CLIENT_ID,
		}).toString()}`,
		instructions: "Sign in with the Qoder account Pi should use.",
	});

	const pollUrl = `${OPENAPI_BASE}/api/v1/deviceToken/poll?${new URLSearchParams({
		nonce,
		verifier,
		challenge_method: "S256",
	}).toString()}`;
	const deadline = Date.now() + LOGIN_TIMEOUT_MS;
	let announced = false;

	while (Date.now() < deadline) {
		interaction.signal.throwIfAborted();
		const response = await fetch(pollUrl, { headers: regionHeaders(), signal: interaction.signal });
		if (response.status === PENDING_STATUS) {
			if (!announced) {
				announced = true;
				interaction.notify({ type: "progress", message: "Waiting for the browser sign-in..." });
			}
			await sleep(POLL_INTERVAL_MS, interaction.signal);
			continue;
		}
		if (!response.ok) {
			const detail = await response.text().catch(() => "");
			throw new Error(`Qoder sign-in failed with HTTP ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`);
		}
		const payload = (await response.json()) as Record<string, unknown>;
		const access = stringField(payload, "token", "device_token", "access_token");
		const refresh = stringField(payload, "refresh_token");
		if (!access) {
			await sleep(POLL_INTERVAL_MS, interaction.signal);
			continue;
		}
		if (!refresh) throw new Error("Qoder sign-in returned no refresh token");
		return { type: "oauth", access: normalizeToken(access), refresh, expires: expiryOf(payload) };
	}

	throw new Error("Qoder login timed out after 5 minutes");
}

export async function refreshQoder(credential: OAuthCredential): Promise<OAuthCredential> {
	const refreshToken = credential.refresh?.trim();
	if (!refreshToken) throw new Error("Qoder credential has no refresh token; run /login qoder again.");

	const response = await fetch(`${OPENAPI_BASE}/api/v1/deviceToken/refresh`, {
		method: "POST",
		headers: { ...regionHeaders(), "Content-Type": "application/json" },
		body: JSON.stringify({ refresh_token: refreshToken }),
	});
	if (response.status === 400 || response.status === 401) {
		throw new Error("Qoder rejected the refresh token; run /login qoder again.");
	}
	if (!response.ok) throw new Error(`Qoder token refresh failed with HTTP ${response.status}`);

	const payload = (await response.json()) as Record<string, unknown>;
	const access = stringField(payload, "device_token", "token", "access_token");
	if (!access) throw new Error("Qoder token refresh returned no access token");
	return {
		type: "oauth",
		access: normalizeToken(access),
		refresh: stringField(payload, "refresh_token") ?? refreshToken,
		expires: expiryOf(payload),
	};
}

const users = new Map<string, QoderUser>();

export async function resolveUser(token: string, signal?: AbortSignal): Promise<QoderUser> {
	const key = normalizeToken(token);
	const known = users.get(key);
	if (known) return known;

	const response = await fetch(`${OPENAPI_BASE}/api/v1/userinfo`, {
		headers: {
			...regionHeaders(),
			Authorization: `Bearer ${key}`,
			"Cosy-ClientType": "5",
			"Cosy-Version": "1.1.110",
		},
		signal,
	});
	if (!response.ok) throw new Error(`Qoder userinfo failed with HTTP ${response.status}`);

	const payload = (await response.json()) as Record<string, unknown>;
	const id = typeof payload.id === "string" ? payload.id : undefined;
	if (!id) throw new Error("Qoder userinfo returned no user id");
	const user: QoderUser = { id };
	users.set(key, user);
	return user;
}

export function clearUserCache(): void {
	users.clear();
}
