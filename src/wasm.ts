import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import init, { QoderContext, generate_runtime_auth_fields } from "./wasm-glue.js";
import type { PreparedRequest } from "./wasm-glue.js";
import { COSY_VERSION, EXTENSION_DIR, OPENAPI_BASE, REGION, describeFailure } from "./qoder.ts";

const MACHINE_ID_FILE = join(EXTENSION_DIR, "machine-id");

let machineId: string | undefined;
let wasmReady: Promise<unknown> | undefined;
let cached: { token: string; uid: string; context: QoderContext } | undefined;

export function getMachineId(): string {
	if (machineId) return machineId;
	try {
		const stored = readFileSync(MACHINE_ID_FILE, "utf8").trim();
		if (stored) {
			machineId = stored;
			return stored;
		}
	} catch {}
	const created = randomUUID();
	try {
		mkdirSync(EXTENSION_DIR, { recursive: true });
		writeFileSync(MACHINE_ID_FILE, created);
	} catch {}
	machineId = created;
	return created;
}

async function ensureWasm(): Promise<void> {
	wasmReady ??= init({
		module_or_path: readFileSync(new URL("../assets/qoder-auth.wasm", import.meta.url)),
	}).catch((error: unknown) => {
		wasmReady = undefined;
		throw error;
	});
	await wasmReady;
}

async function getContext(token: string, uid: string): Promise<QoderContext> {
	if (cached?.token === token && cached.uid === uid) return cached.context;
	await ensureWasm();
	if (cached) {
		try {
			cached.context.free();
		} catch {}
	}
	const fields = JSON.parse(
		generate_runtime_auth_fields(
			JSON.stringify({
				uid,
				security_oauth_token: token,
				organization_id: "",
				organization_tags: [],
				data_policy_agreed: true,
			}),
		),
	) as { encrypt_user_info: string; key: string };
	if (!fields.encrypt_user_info || !fields.key) throw new Error("Qoder auth fields were empty");
	const context = new QoderContext(
		getMachineId(),
		COSY_VERSION,
		JSON.stringify({ uid, encrypt_user_info: fields.encrypt_user_info, key: fields.key }),
		"{}",
	);
	cached = { token, uid, context };
	return context;
}

export function resetContext(): void {
	if (!cached) return;
	try {
		cached.context.free();
	} catch {}
	cached = undefined;
}

function headersOf(prepared: PreparedRequest): Record<string, string> {
	const headers: Record<string, string> = { "X-Qoder-Region": REGION };
	prepared.headers.forEach((value, key) => {
		headers[key] = value;
	});
	return headers;
}

export interface SignedRequest {
	url: string;
	headers: Record<string, string>;
	body: string | undefined;
}

export async function prepareRequest(
	token: string,
	uid: string,
	path: string,
	method: string,
	body?: string,
): Promise<SignedRequest> {
	const context = await getContext(token, uid);
	const prepared = context.prepareRequest(
		OPENAPI_BASE,
		path,
		method,
		"auth",
		body,
		JSON.stringify({ Accept: "application/json" }),
	);
	try {
		return { url: prepared.url, headers: headersOf(prepared), body: prepared.body };
	} finally {
		prepared.free();
	}
}

export async function prepareInferRequest(
	token: string,
	uid: string,
	bodyJson: string,
	modelKey: string,
): Promise<SignedRequest> {
	const context = await getContext(token, uid);
	const prepared = context.prepareInferRequest(OPENAPI_BASE, bodyJson, modelKey, "system");
	try {
		if (!prepared.body) throw new Error("Qoder returned an empty inference body");
		return { url: prepared.url, headers: headersOf(prepared), body: prepared.body };
	} finally {
		prepared.free();
	}
}

export async function fetchModelCatalog(token: string, uid: string, signal?: AbortSignal): Promise<unknown> {
	const request = await prepareRequest(token, uid, "/algo/api/v2/model/list", "GET");
	const response = await fetch(request.url, { method: "GET", headers: request.headers, signal });
	if (!response.ok) throw new Error(describeFailure(response.status, await response.text().catch(() => "")));
	return response.json();
}
