import { randomUUID } from "node:crypto";
import type { Api, Model, SimpleStreamOptions, TranscriptContext } from "@earendil-works/pi-ai";
import { getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai";
import { AGENT_ID } from "./qoder.ts";

const DEFAULT_MAX_TOKENS = 32_000;
const CONTINUATION_TEXT = "Continue.";
const EMPTY_TOOL_OUTPUT = "(no output)";

const EFFORT: Record<string, string> = {
	off: "none",
	minimal: "minimal",
	low: "low",
	medium: "medium",
	high: "high",
	xhigh: "xhigh",
	max: "max",
};

interface Block {
	type?: string;
	text?: string;
	id?: string;
	name?: string;
	arguments?: unknown;
	data?: string;
	mimeType?: string;
}

interface Part {
	type: string;
	[key: string]: unknown;
}

interface OutMessage {
	role: string;
	content: string | Part[];
	contents?: Part[];
	tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>;
	tool_call_id?: string;
	is_error?: boolean;
}

interface TranscriptMessage {
	role: string;
	content?: unknown;
	toolCallId?: string;
	isError?: boolean;
}

function blocksOf(content: unknown): Block[] {
	if (!Array.isArray(content)) return [];
	return content.filter((block): block is Block => Boolean(block) && typeof block === "object");
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	return blocksOf(content)
		.map((block) => {
			if (block.type === "text" && typeof block.text === "string") return block.text;
			if (block.type === "image") return "[image omitted]";
			return "";
		})
		.filter(Boolean)
		.join("\n");
}

function userMessage(content: unknown): OutMessage | undefined {
	if (typeof content === "string") {
		const text = content.trim();
		return text ? { role: "user", content: text } : undefined;
	}
	const parts: Part[] = [];
	let vision = false;
	for (const block of blocksOf(content)) {
		if (block.type === "text" && block.text) {
			parts.push({ type: "text", text: block.text });
		} else if (block.type === "image" && block.data) {
			const mime = block.mimeType || "image/png";
			parts.push({ type: "image_url", image_url: { url: `data:${mime};base64,${block.data}` } });
			vision = true;
		}
	}
	if (parts.length === 0) return undefined;
	return vision ? { role: "user", content: parts, contents: parts } : { role: "user", content: parts };
}

export function toMessages(messages: readonly TranscriptMessage[]): OutMessage[] {
	const out: OutMessage[] = [];
	for (const message of messages) {
		if (!message || typeof message !== "object") continue;
		if (message.role === "user") {
			const built = userMessage(message.content);
			if (built) out.push(built);
		} else if (message.role === "assistant") {
			const text = blocksOf(message.content)
				.filter((block) => block.type === "text" && block.text)
				.map((block) => block.text as string)
				.join("\n");
			const calls = blocksOf(message.content)
				.filter((block) => block.type === "toolCall")
				.map((block) => ({
					id: String(block.id ?? randomUUID()),
					type: "function" as const,
					function: { name: String(block.name ?? ""), arguments: JSON.stringify(block.arguments ?? {}) },
				}));
			if (!text && calls.length === 0) continue;
			out.push({ role: "assistant", content: text, ...(calls.length > 0 ? { tool_calls: calls } : {}) });
		} else if (message.role === "toolResult") {
			out.push({
				role: "tool",
				content: textOf(message.content).trim() || EMPTY_TOOL_OUTPUT,
				tool_call_id: String(message.toolCallId ?? ""),
				...(message.isError ? { is_error: true } : {}),
			});
		}
	}
	if (out.length === 0 || out.at(-1)?.role === "assistant") {
		out.push({ role: "user", content: CONTINUATION_TEXT });
	}
	return out;
}

const sessions = new Map<string, { requestSetId: string; sessionId: string }>();

function sessionIds(key: string): { requestSetId: string; sessionId: string } {
	let ids = sessions.get(key);
	if (!ids) {
		ids = { requestSetId: randomUUID(), sessionId: randomUUID() };
		sessions.set(key, ids);
	}
	return ids;
}

export function resetSessionState(): void {
	sessions.clear();
}

export function envelope(
	model: Model<Api>,
	context: TranscriptContext,
	options: SimpleStreamOptions | undefined,
	sessionKey: string,
): Record<string, unknown> {
	const ids = sessionIds(sessionKey);
	const requestId = randomUUID();
	const messages = context.messages as readonly TranscriptMessage[];
	const effort = options?.reasoning ? EFFORT[options.reasoning] : undefined;
	const maxTokens = Math.min(options?.maxTokens ?? model.maxTokens, model.maxTokens || DEFAULT_MAX_TOKENS);
	const system = getCurrentSystemPrompt(messages);
	const transcript = toMessages(messages);
	if (system.trim()) transcript.unshift({ role: "system", content: system });

	return {
		request_id: requestId,
		chat_record_id: requestId,
		request_set_id: ids.requestSetId,
		session_id: ids.sessionId,
		stream: true,
		chat_task: "FREE_INPUT",
		is_reply: true,
		is_retry: false,
		source: 1,
		version: "3",
		agent_id: AGENT_ID,
		aliyun_user_type: "",
		system,
		messages: transcript,
		tools: getCurrentTools(messages).map((tool) => ({
			type: "function",
			function: { name: tool.name, description: tool.description ?? "", parameters: tool.parameters ?? {} },
		})),
		parameters: {
			max_tokens: maxTokens,
			...(options?.temperature !== undefined ? { temperature: options.temperature } : {}),
			...(effort !== undefined ? { reasoning_effort: effort, enable_thinking: effort !== "none" } : {}),
		},
		model_config: {
			key: model.id,
			display_name: model.name,
			model: "",
			is_vl: model.input.includes("image"),
			is_reasoning: model.reasoning,
			max_input_tokens: model.contextWindow,
			source: "system",
			format: "openai",
			api_key: "",
			url: "",
		},
	};
}
