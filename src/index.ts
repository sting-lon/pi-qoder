import { createProvider } from "@earendil-works/pi-ai";
import type { OAuthCredential, SimpleStreamOptions, StreamOptions } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { clearUserCache, loginQoder, refreshQoder } from "./auth";
import { fetchModels, seedModels } from "./catalog";
import { streamQoder } from "./chat";
import { OPENAPI_BASE, PROVIDER_ID, normalizeToken } from "./qoder";
import { resetSessionState } from "./transcript";
import { resetContext } from "./wasm";

export default function qoderProvider(pi: ExtensionAPI): void {
	pi.on("session_start", resetSessionState);
	pi.on("session_shutdown", () => {
		resetSessionState();
		clearUserCache();
		resetContext();
	});

	pi.registerProvider(
		createProvider({
			id: PROVIDER_ID,
			name: "Qoder",
			baseUrl: OPENAPI_BASE,
			auth: {
				oauth: {
					name: "Qoder",
					loginLabel: "Sign in with Qoder",
					isSubscription: true,
					login: loginQoder,
					refresh: refreshQoder,
					toAuth: (credential: OAuthCredential) => Promise.resolve({ apiKey: normalizeToken(credential.access) }),
				},
			},
			models: seedModels(),
			fetchModels,
			api: {
				stream: (model, context, options?: StreamOptions) => streamQoder(model, context, options as SimpleStreamOptions),
				streamSimple: streamQoder,
			},
		}),
	);
}
