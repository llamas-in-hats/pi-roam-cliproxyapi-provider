import {
	arr,
	bool,
	type Ctx,
	contribute,
	type FacetHost,
	type JsonValue,
	map,
	method,
	obj,
	type PiRoamPrincipal,
	str,
	ThingId,
	unknown,
} from "@earendil-works/pi-roam/v1";
import {
	configFile,
	defineConfigFile,
	KeptDeclaration,
	KeptDeclarations,
	keepThingsFrom,
	keptEntry,
	keyedThingId,
	type LayerEntry,
	Things,
} from "@earendil-works/pi-roam/v1/server";
import { serverRoot } from "./address.ts";
import { credentialFor } from "./file-auth.ts";
import { FileProvider } from "./file-contract.ts";
import { cliproxyapiPlugin } from "./plugin.ts";

const reporter = cliproxyapiPlugin.id("keeper");
export const GatewayFile = defineConfigFile({
	name: "com.acgso.cliproxyapi.json",
	format: "json",
	schema: obj({ providers: map(unknown()) }),
	display: { "/providers/*": "present" },
	reporters: [reporter],
});
export const Keeper = cliproxyapiPlugin.local("gateway-keeper", {
	version: 1,
	params: {},
	members: {
		declarations: arr(KeptDeclaration),
		ready: map(obj({ root: str(), edge: bool() })),
		configured: method(obj({ thing: ThingId }), bool()),
	},
});

function allowed(raw: unknown, edge: boolean): raw is { baseUrl: string; credentialFile: string } {
	return (
		raw !== null &&
		typeof raw === "object" &&
		!Array.isArray(raw) &&
		Object.keys(raw).length === 2 &&
		Object.hasOwn(raw, "baseUrl") &&
		"baseUrl" in raw &&
		typeof raw.baseUrl === "string" &&
		raw.baseUrl.startsWith("https://") &&
		serverRoot(raw.baseUrl) === raw.baseUrl &&
		URL.parse(raw.baseUrl)?.origin === raw.baseUrl &&
		Object.hasOwn(raw, "credentialFile") &&
		"credentialFile" in raw &&
		(raw.credentialFile === credentialFor(edge) ||
			raw.credentialFile === (edge ? "~/.config/roam-cliproxy/cloudflare.json" : "~/.pi/agent/cliproxyapi.json"))
	);
}

export function serveKeeper(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(Keeper, (_params, self) => {
		const things = self.get(Things, {});
		const file = configFile(self, GatewayFile);
		const state = self.follow(file.attach);
		const kept = keepThingsFrom(self, GatewayFile, {
			keeper: cliproxyapiPlugin.name,
			reporter,
			kinds: [FileProvider.name],
			dependencies: [],
			by: async (_ctx, context) => ({ kind: "person", person: await things.owner({}, context) }),
			pointer: (key) => `/providers/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`,
			rawEntries: ({ value }) => value.providers as Record<string, JsonValue>,
			entries: async ({ layer, value }) => {
				const entries = new Map<string, LayerEntry>();
				for (const [key, raw] of Object.entries(value.providers)) {
					const edge = key === "cloudflare";
					if ((!edge && key !== "gateway") || !allowed(raw, edge)) {
						entries.set(key, {
							kind: "refused",
							reason: "Expected an HTTPS origin and the designated per-user credential file.",
						});
						continue;
					}
					entries.set(key, {
						kind: "entry",
						entry: keptEntry(FileProvider, {
							key,
							layer,
							name: edge ? "CLIProxyAPI Cloudflare" : "CLIProxyAPI Gateway",
							input: {},
							prepared: { root: raw.baseUrl },
						}),
					});
				}
				return entries;
			},
		});
		// A parse error can leave the last good entry settled. Don't offer models from that snapshot.
		const pi = self.open(
			(ctx) => things.pi({}, ctx),
			() => {},
		);
		const ready = self.derive([state, kept.settled, kept.declarations], ([now, settled, declarations]) => {
			const routes: Record<string, { root: string; edge: boolean }> = {};
			if (now.problems.length) return routes;
			for (const d of declarations) {
				if (
					d.kind !== FileProvider.name ||
					d.layer === "organization" ||
					(d.key !== "gateway" && d.key !== "cloudflare")
				)
					continue;
				const id = keyedThingId(pi.value, { kind: "keyed", thingKind: d.kind, key: d.key });
				const edge = d.key === "cloudflare";
				const layer = now.layers[d.layer];
				if (
					settled.includes(id) &&
					layer.kind === "read" &&
					!layer.sources.some((s) => s.kept) &&
					Object.hasOwn(layer.value.providers, d.key)
				) {
					const raw = layer.value.providers[d.key];
					if (allowed(raw, edge) && (d.prepared as { root?: string })?.root === raw.baseUrl)
						routes[id] = { root: raw.baseUrl, edge };
				}
			}
			return routes;
		});
		return {
			declarations: kept.declarations,
			ready,
			configured: async ({ thing }, ctx) => {
				const pi = await things.pi({}, ctx);
				if (
					thing !==
					keyedThingId(pi, {
						kind: "keyed",
						thingKind: FileProvider.name,
						key: ready.value[thing]?.edge ? "cloudflare" : "gateway",
					})
				)
					return false;
				const from = await things.keptOf({ thing }, ctx);
				if (from?.keeper !== cliproxyapiPlugin.name || from.file !== GatewayFile.name) return false;
				return file.current(state.value.generation) && kept.settled.value.includes(thing) && !!ready.value[thing];
			},
		};
	});
	contribute(host, cliproxyapiPlugin.id("kept-declarations"), (self) =>
		self.contribute(KeptDeclarations, self.get(Keeper, {}).declarations),
	);
}

export async function isConfigured(thing: ThingId, ctx: Ctx<PiRoamPrincipal>): Promise<boolean> {
	return (await ctx.get(Keeper, {})).configured({ thing }, ctx);
}
