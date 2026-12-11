import { randomUUID } from "node:crypto";
import type {
	Api,
	AssistantMessage,
	AssistantMessageEventStream,
	Model,
	SimpleStreamOptions,
	ToolCall,
	TranscriptContext,
} from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { resolveUser } from "./auth.ts";
import { describeFailure, normalizeToken } from "./qoder.ts";
import { envelope } from "./transcript.ts";
import { prepareInferRequest } from "./wasm.ts";

const DEFAULT_MAX_TOKENS = 32_000;
const IDLE_TIMEOUT_MS = 180_000;

interface StreamContext {
	stream: AssistantMessageEventStream;
	output: AssistantMessage;
	model: Model<Api>;
	context: TranscriptContext;
	options?: SimpleStreamOptions;
	abort: AbortController;
	idle?: Error;
}

class Accumulator {
	private readonly stream: AssistantMessageEventStream;
	private readonly output: AssistantMessage;
	private started = false;
	private textIndex = -1;
	private thinkingIndex = -1;
	private finishReason: string | undefined;
	private readonly calls: Array<{ contentIndex: number; call: ToolCall; args: string }> = [];
	private readonly byIndex = new Map<number, { contentIndex: number; call: ToolCall; args: string }>();

	constructor(stream: AssistantMessageEventStream, output: AssistantMessage) {
		this.stream = stream;
		this.output = output;
	}

	apply(frame: Record<string, unknown>): void {
		const usage = frame.usage as Record<string, unknown> | undefined;
		if (usage) this.applyUsage(usage);

		const choices = frame.choices;
		if (!Array.isArray(choices) || choices.length === 0) return;
		const choice = choices[0] as { delta?: Record<string, unknown>; finish_reason?: unknown };
		if (typeof choice.finish_reason === "string" && choice.finish_reason) this.finishReason = choice.finish_reason;

		const delta = choice.delta;
		if (!delta) return;
		if (typeof delta.reasoning_content === "string" && delta.reasoning_content) this.thinking(delta.reasoning_content);
		if (typeof delta.content === "string" && delta.content) this.text(delta.content);
		if (Array.isArray(delta.tool_calls)) {
			for (const raw of delta.tool_calls) {
				const entry = raw as { index?: number; id?: string; function?: { name?: string; arguments?: string } };
				this.toolCall(
					typeof entry.index === "number" ? entry.index : this.calls.length,
					entry.id,
					entry.function?.name,
					entry.function?.arguments ?? "",
				);
			}
		}
	}

	private start(): void {
		if (this.started) return;
		this.started = true;
		this.stream.push({ type: "start", partial: this.output });
	}

	private thinking(delta: string): void {
		this.start();
		if (this.thinkingIndex === -1) {
			this.thinkingIndex = this.output.content.length;
			this.output.content.push({ type: "thinking", thinking: "" });
			this.stream.push({ type: "thinking_start", contentIndex: this.thinkingIndex, partial: this.output });
		}
		const block = this.output.content[this.thinkingIndex] as { thinking: string };
		block.thinking += delta;
		this.stream.push({ type: "thinking_delta", contentIndex: this.thinkingIndex, delta, partial: this.output });
	}

	private text(delta: string): void {
		this.start();
		this.closeThinking();
		if (this.textIndex === -1) {
			this.textIndex = this.output.content.length;
			this.output.content.push({ type: "text", text: "" });
			this.stream.push({ type: "text_start", contentIndex: this.textIndex, partial: this.output });
		}
		const block = this.output.content[this.textIndex] as { text: string };
		block.text += delta;
		this.stream.push({ type: "text_delta", contentIndex: this.textIndex, delta, partial: this.output });
	}

	private toolCall(index: number, id: string | undefined, name: string | undefined, args: string): void {
		this.start();
		this.closeThinking();
		this.closeText();
		let entry = this.byIndex.get(index);
		if (!entry) {
			const call: ToolCall = { type: "toolCall", id: id || randomUUID(), name: name ?? "", arguments: {} };
			entry = { contentIndex: this.output.content.length, call, args: "" };
			this.output.content.push(call);
			this.byIndex.set(index, entry);
			this.calls.push(entry);
			this.stream.push({ type: "toolcall_start", contentIndex: entry.contentIndex, partial: this.output });
		}
		if (name && !entry.call.name) entry.call.name = name;
		if (!args) return;
		const cumulative = entry.args.length > 0 && args.startsWith(entry.args);
		const chunk = cumulative ? args.slice(entry.args.length) : args;
		entry.args = cumulative ? args : entry.args + args;
		if (!chunk) return;
		this.stream.push({ type: "toolcall_delta", contentIndex: entry.contentIndex, delta: chunk, partial: this.output });
	}

	private closeThinking(): void {
		if (this.thinkingIndex === -1) return;
		const block = this.output.content[this.thinkingIndex] as { thinking: string };
		this.stream.push({
			type: "thinking_end",
			contentIndex: this.thinkingIndex,
			content: block.thinking,
			partial: this.output,
		});
		this.thinkingIndex = -1;
	}

	private closeText(): void {
		if (this.textIndex === -1) return;
		const block = this.output.content[this.textIndex] as { text: string };
		this.stream.push({ type: "text_end", contentIndex: this.textIndex, content: block.text, partial: this.output });
		this.textIndex = -1;
	}

	private applyUsage(usage: Record<string, unknown>): void {
		const input = typeof usage.prompt_tokens === "number" ? usage.prompt_tokens : 0;
		const output = typeof usage.completion_tokens === "number" ? usage.completion_tokens : 0;
		if (input === 0 && output === 0) return;
		const details = usage.prompt_tokens_details as { cached_tokens?: number } | undefined;
		this.output.usage.input = input;
		this.output.usage.output = output;
		this.output.usage.cacheRead = typeof details?.cached_tokens === "number" ? details.cached_tokens : 0;
		this.output.usage.cacheWrite = 0;
		this.output.usage.totalTokens = input + output;
	}

	finish(): "stop" | "length" | "toolUse" {
		if (!this.started) throw new Error("Qoder returned no content");
		this.closeThinking();
		this.closeText();
		for (const entry of this.calls) {
			try {
				entry.call.arguments = entry.args ? (JSON.parse(entry.args) as ToolCall["arguments"]) : {};
			} catch {
				entry.call.arguments = {};
			}
			this.stream.push({ type: "toolcall_end", contentIndex: entry.contentIndex, toolCall: entry.call, partial: this.output });
		}
		this.output.usage.totalTokens = this.output.usage.input + this.output.usage.output;
		if (this.calls.length > 0) return "toolUse";
		if (this.finishReason === "length" || this.finishReason === "max_tokens") return "length";
		return "stop";
	}
}

async function readFrames(
	response: Response,
	onFrame: (frame: Record<string, unknown>) => Promise<void>,
	signal: AbortSignal,
	onIdle: (error: Error) => void,
): Promise<void> {
	const decoder = new TextDecoder();
	let buffer = "";
	let timer: ReturnType<typeof setTimeout> | undefined;
	const arm = () => {
		if (timer) clearTimeout(timer);
		timer = setTimeout(() => onIdle(new Error(`Qoder stream was idle for ${IDLE_TIMEOUT_MS / 1000}s`)), IDLE_TIMEOUT_MS);
	};

	const consume = async (frame: string): Promise<void> => {
		const line = frame.split("\n").find((entry) => entry.startsWith("data:"));
		if (!line) return;
		const payload = line.slice(5).trim();
		if (!payload || payload === "[DONE]") return;
		let outer: { body?: string };
		try {
			outer = JSON.parse(payload) as { body?: string };
		} catch {
			return;
		}
		if (typeof outer.body !== "string") return;
		let inner: Record<string, unknown>;
		try {
			inner = JSON.parse(outer.body) as Record<string, unknown>;
		} catch {
			return;
		}
		await onFrame(inner);
	};

	try {
		arm();
		for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
			if (signal.aborted) break;
			arm();
			buffer += decoder.decode(chunk, { stream: true });
			let index: number;
			while ((index = buffer.indexOf("\n\n")) >= 0) {
				const frame = buffer.slice(0, index);
				buffer = buffer.slice(index + 2);
				await consume(frame);
			}
		}
		const tail = buffer + decoder.decode();
		if (tail.trim()) await consume(tail);
	} finally {
		if (timer) clearTimeout(timer);
	}
}

async function run(streamContext: StreamContext): Promise<void> {
	const { model, context, options, output, stream, abort } = streamContext;
	const token = options?.apiKey ? normalizeToken(options.apiKey) : undefined;
	if (!token) throw new Error("Not logged in to Qoder. Run /login qoder.");

	const user = await resolveUser(token, abort.signal);
	const signed = await prepareInferRequest(
		token,
		user.id,
		JSON.stringify(envelope(model, context, options, options?.sessionId?.trim() || "default")),
		model.id,
	);

	let payload = signed.body;
	const replacement = (await options?.onPayload?.({ url: signed.url, headers: signed.headers, body: payload } as never, model)) as
		| { body?: unknown }
		| undefined;
	if (typeof replacement?.body === "string") payload = replacement.body;

	const response = await fetch(signed.url, { method: "POST", headers: signed.headers, body: payload, signal: abort.signal });
	await options?.onResponse?.({ status: response.status, headers: response.headers } as never, model);

	if (!response.ok) throw new Error(describeFailure(response.status, await response.text().catch(() => "")));

	const accumulator = new Accumulator(stream, output);
	await readFrames(
		response,
		async (frame) => {
			await options?.onProviderStreamEvent?.(frame, model);
			accumulator.apply(frame);
		},
		abort.signal,
		(error) => {
			streamContext.idle = error;
			abort.abort(error);
		},
	);

	const reason = accumulator.finish();
	output.stopReason = reason;
	stream.push({ type: "done", reason, message: output });
	stream.end();
}

export function streamQoder(
	model: Model<Api>,
	context: TranscriptContext,
	options?: SimpleStreamOptions,
): AssistantMessageEventStream {
	const stream = createAssistantMessageEventStream();
	const abort = new AbortController();
	const forward = () => abort.abort();
	options?.signal?.addEventListener("abort", forward, { once: true });

	const streamContext: StreamContext = {
		stream,
		output: {
			role: "assistant",
			content: [],
			api: model.api,
			provider: model.provider,
			model: model.id,
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "pending",
			timestamp: Date.now(),
			...(options?.reasoning ? { thinkingLevel: options.reasoning } : {}),
		},
		model,
		context,
		options,
		abort,
	};

	void (async () => {
		try {
			await run(streamContext);
		} catch (error) {
			const aborted = abort.signal.aborted && !streamContext.idle;
			streamContext.output.stopReason = aborted ? "aborted" : "error";
			streamContext.output.errorMessage = error instanceof Error ? error.message : String(error);
			stream.push({ type: "error", reason: aborted ? "aborted" : "error", error: streamContext.output });
			stream.end();
		} finally {
			options?.signal?.removeEventListener("abort", forward);
		}
	})();

	return stream;
}
