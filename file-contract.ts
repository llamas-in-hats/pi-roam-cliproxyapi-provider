import { type IdOf, obj, str } from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { cliproxyapiPlugin } from "./plugin.ts";

// A separate, file-only kind. Never treat a normal interactive account as a file provider.
export const FileProvider = cliproxyapiPlugin.thing("gateway", {
	implements: ModelProvider,
	version: 1,
	input: obj({}),
	state: {},
	methods: {},
	ticks: {},
});
export const FileAccountId = str<IdOf<typeof FileProvider>>();
