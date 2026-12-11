export interface WasmHeaders {
	forEach(callback: (value: string, key: string) => void): void;
	get(name: string): string | null;
}

export interface PreparedRequest {
	readonly url: string;
	readonly headers: WasmHeaders;
	readonly headerCount: number;
	readonly body: string | undefined;
	free(): void;
}

export declare class QoderContext {
	constructor(machineId: string, cosyVersion: string, userInfoJson: string, hostInfoJson: string);
	prepareRequest(
		endpoint: string,
		path: string,
		method: string,
		authType: string,
		body?: string,
		headersJson?: string,
	): PreparedRequest;
	prepareInferRequest(endpoint: string, bodyJson: string, modelKey: string, modelSource: string): PreparedRequest;
	refreshAuthFields(userInfoJson: string): void;
	free(): void;
}

export declare class RequestResult {
	readonly url: string;
	readonly headers: WasmHeaders;
	readonly headerCount: number;
	readonly body: string | undefined;
	free(): void;
}

export default function init(input?: {
	module_or_path?: BufferSource | WebAssembly.Module | Response | Promise<Response>;
}): Promise<unknown>;

export declare function initSync(input?: { module: BufferSource | WebAssembly.Module }): unknown;
export declare function generate_runtime_auth_fields(userInfoJson: string): string;
export declare function decrypt_server_response(text: string): string;
export declare function get_httpdns_account_id(): string;
export declare function get_httpdns_secret_key(): string;
export declare function get_httpdns_config(): string;
export declare function build_httpdns_url(...args: unknown[]): string;
export declare function get_profile_key_fingerprint(): string;
