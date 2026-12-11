import type { Model, RefreshModelsContext } from "@earendil-works/pi-ai";
import { resolveUser } from "./auth.ts";
import { API_ID, OPENAPI_BASE, PROVIDER_ID } from "./qoder.ts";
import { fetchModelCatalog } from "./wasm.ts";

const MAX_TOKENS = 32_000;
const DEFAULT_CONTEXT_WINDOW = 200_000;

interface CatalogEntry {
	key: string;
	display_name?: string;
	max_input_tokens?: number;
	is_vl?: boolean;
	is_reasoning?: boolean;
	enable?: boolean;
}

const SEED: Array<[string, string, number, boolean]> = [
	["auto", "Auto", 200_000, false],
	["ultimate", "Ultimate", 1_000_000, true],
	["fast", "Fast", 200_000, false],
	["efficient", "Efficient", 200_000, false],
	["smodel", "Sonus", 180_000, true],
	["cmodel", "Cantus", 180_000, true],
	["qmodel_latest", "Qwen4-Max", 1_000_000, true],
	["qmodel_38max", "Qwen3.8-Max", 180_000, true],
	["qfmodel", "Qwen3.8-Flash", 180_000, true],
	["mmodel_latest", "MiniMax-M4", 180_000, true],
	["jmodel", "Step-5", 1_000_000, true],
	["kmodel_latest", "Kimi-K3.1-Pro", 180_000, false],
	["kmodel", "Kimi-K2.8-Preview", 200_000, false],
	["gmodel_latest", "GLM-5.4", 180_000, true],
	["gmodel", "GLM-5.3", 180_000, true],
	["gfmodel", "GLM-5.3-Flash", 1_000_000, true],
	["dmodel", "DeepSeek-V4-Pro", 1_000_000, true],
	["dfmodel", "DeepSeek-Flash", 1_000_000, true],
	["mmodel", "MiniMax-M3.1-Flash", 180_000, true],
	["xmodel", "MiMo-V2.6-Pro", 1_000_000, true],
];

function toModel(key: string, name: string, contextWindow: number, reasoning: boolean): Model<typeof API_ID> {
	return {
		id: key,
		name,
		api: API_ID,
		provider: PROVIDER_ID,
		baseUrl: OPENAPI_BASE,
		input: ["text", "image"],
		reasoning,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow,
		maxTokens: MAX_TOKENS,
	};
}

export function seedModels(): Model<typeof API_ID>[] {
	return SEED.map(([key, name, contextWindow, reasoning]) => toModel(key, name, contextWindow, reasoning));
}

export async function fetchModels(context: RefreshModelsContext): Promise<Model<typeof API_ID>[]> {
	const token = context.credential?.type === "api_key" ? context.credential.key : undefined;
	if (!token || !context.allowNetwork) return [];

	const user = await resolveUser(token, context.signal);
	const catalog = (await fetchModelCatalog(token, user.id, context.signal)) as { assistant?: CatalogEntry[] };
	const entries = (catalog.assistant ?? []).filter((entry) => entry.enable !== false);

	return entries.map((entry) =>
		toModel(
			entry.key,
			entry.display_name || entry.key,
			entry.max_input_tokens && entry.max_input_tokens > 0 ? entry.max_input_tokens : DEFAULT_CONTEXT_WINDOW,
			entry.is_reasoning === true,
		),
	);
}
