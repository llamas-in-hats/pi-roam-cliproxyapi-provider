import {
	arr,
	bool,
	type Ctx,
	EpochMs,
	epochNow,
	epochOf,
	type FacetHost,
	type IdOf,
	invalid,
	type JsonValue,
	method,
	obj,
	type PiRoamPrincipal,
	str,
	unknown,
} from "@earendil-works/pi-roam/v1";
import {
	DEFAULT_PROMPT_CACHE,
	ModelId,
	type ModelProviderInfo,
	type ModelsRefreshedAt,
	PromptCache,
	TypedModelInfo,
} from "@earendil-works/pi-roam/v1/providers";
import { policyRefusal, runBlock, sameRuns, ThingBlocks, Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import {
	CheckSchedule,
	type ModelDefinitionSource,
	ModelRows,
	modelDefinition,
	modelInfo,
	modelRows,
	setPromptCache,
	typedModelInfo,
} from "@earendil-works/pi-roam/v1/server/providers";
import { discover, Entry, offeredModel, offeredModels } from "./catalog.ts";
import { PROVIDER } from "./contract.ts";
import { readCredentials } from "./file-auth.ts";
import { FileAccountId, FileProvider } from "./file-contract.ts";

import { isConfigured, Keeper, serveKeeper } from "./keeper.ts";
import { cliproxyapiPlugin } from "./plugin.ts";

type Account = IdOf<typeof FileProvider>;
type Context = Ctx<PiRoamPrincipal>;
const ttl = 4 * 60 * 60 * 1000;
const runsFor = (root: string) => ({ kind: "url", url: `${root}/` }) as const;
const Cache = cliproxyapiPlugin.thingValue(FileProvider, "file-cache", {
	version: 1,
	schema: PromptCache,
	empty: DEFAULT_PROMPT_CACHE,
});
// Only non-secret model metadata is durable. Credentials are re-read for every request.
const Listing = cliproxyapiPlugin.thingValue(FileProvider, "listing", {
	version: 1,
	schema: obj({ entries: arr(Entry), checkedAt: EpochMs }),
	empty: { entries: [], checkedAt: epochOf(0) },
});
const Catalog = cliproxyapiPlugin.local("file-catalog", {
	version: 1,
	params: { thing: FileAccountId },
	members: {
		available: bool(),
		rows: ModelRows,
		typed: arr(TypedModelInfo),
		definition: method(obj({ model: ModelId }), unknown()),
		refresh: method(obj({})),
		invalidate: method(obj({})),
	},
});
async function allowed(thing: Account, ctx: Context) {
	const blocks = await ctx.get(ThingBlocks, { thing, kind: FileProvider.name });
	if (!(await isConfigured(thing, ctx))) throw invalid("args", "CLIProxyAPI file provider is not configured");
	const root = (await ctx.get(Keeper, {})).ready.value[thing];
	if (!root) throw invalid("args", "Gateway unavailable");
	const denied = runBlock(blocks.judged.value, runsFor(root.root));
	if (denied) throw policyRefusal(FileProvider.name, denied);
	ctx.abortSignal?.throwIfAborted();
	return root;
}
async function key(thing: Account, ctx: Context) {
	const { root, edge } = await allowed(thing, ctx);
	const value = await readCredentials(root, edge);
	if ((await allowed(thing, ctx)).root !== root) throw invalid("args", "Gateway changed");
	return { root, value };
}
async function recover(thing: Account, ctx: Context) {
	const things = await ctx.get(Things, {});
	const route = (await ctx.get(Keeper, {})).ready.value[thing];
	if (!route) return;
	const runs = runsFor(route.root);
	const row = await things.judgedRow({ thing }, ctx);
	if (!row || (row.runs && sameRuns(row.runs, runs))) return;
	const { token } = await things.markRuns({ thing }, ctx);
	await things.settleRuns({ thing, token, current: { kind: "known", runs } }, ctx);
}
export const fileDefinitions: ModelDefinitionSource = {
	kind: FileProvider.name,
	definition: async (provider, model, ctx) => {
		const catalog = await ctx.get(Catalog, { thing: provider as Account });
		return ((await catalog.definition({ model }, ctx)) ?? undefined) as JsonValue | undefined;
	},
	typed: async (provider, ctx) => (await ctx.get(Catalog, { thing: provider as Account })).typed.value,
};
export function serveFileProvider(host: FacetHost<PiRoamPrincipal>) {
	serveKeeper(host);
	host.serve(Catalog, ({ thing }, o) => {
		const listing = Listing.at(o, thing);
		const keeper = o.get(Keeper, {});
		const blocks = o.get(ThingBlocks, { thing, kind: FileProvider.name });
		const gate = o.derive([keeper.ready, blocks.judged], ([ready, judged]) =>
			ready[thing] && !runBlock(judged, runsFor(ready[thing]!.root)) ? ready[thing]!.root : "",
		);
		const verified = o.writable("");
		const available = o.derive([gate, verified], ([open, ok]) => !!open && open === ok);
		const summaries = o.derive([listing.value, available, keeper.ready], ([{ entries }, active, ready]) => {
			const chat = [],
				typed = [];
			for (const m of active ? offeredModels(ready[thing]!.root, entries, ready[thing]!.edge) : []) {
				if (m.type === "classifier" || m.type === "image") typed.push(typedModelInfo(m));
				else chat.push(modelInfo(m));
			}
			return { chat, typed };
		});
		const schedule = new CheckSchedule();
		let pending: AbortController | undefined;
		o.on(gate, ({ value }) => {
			if (value) schedule.dueAt(0);
			else {
				pending?.abort();
				verified.set("");
				schedule.dueAt(Infinity);
			}
		});
		const refresh = async (ctx: Context) => {
			if (!gate.value) throw invalid("args", "Gateway not available");
			// Only the newest refresh may publish. Revoking the config or destination cancels the request.
			pending?.abort();
			const current = new AbortController();
			pending = current;
			const signal = ctx.abortSignal ? AbortSignal.any([current.signal, ctx.abortSignal]) : current.signal;
			try {
				const secret = await key(thing, ctx);
				signal.throwIfAborted();
				const entries = await discover(secret.root, secret.value.apiKey, signal, secret.value.headers);
				if ((await allowed(thing, ctx)).root !== secret.root) throw invalid("args", "Gateway changed");
				signal.throwIfAborted();
				await listing.update(
					(old) => (!gate.value || signal.aborted ? old : { entries, checkedAt: epochNow() }),
					ctx,
				);
				signal.throwIfAborted();
				verified.set(secret.root);
				schedule.dueIn(ttl);
				return null;
			} catch (e) {
				if (pending === current && gate.value) {
					if (!signal.aborted) verified.set("");
					schedule.dueIn(60000);
				}
				throw e;
			} finally {
				if (pending === current) pending = undefined;
			}
		};
		o.onLive(async (ctx) => {
			schedule.dueAt(gate.value ? 0 : Infinity);
			await schedule.run(async () => {
				schedule.dueAt(Infinity);
				try {
					await refresh(ctx);
				} catch {
					if (gate.value && !pending) schedule.dueIn(60000);
				}
			}, ctx);
		});
		return {
			available,
			rows: modelRows(
				o,
				o.derive([summaries], ([{ chat }]) => chat),
			),
			typed: o.derive([summaries], ([{ typed }]) => typed),
			definition: async ({ model }) => {
				const root = keeper.ready.value[thing];
				if (!available.value || !root) return null;
				const m = offeredModel(root.root, listing.value.value.entries, model, root.edge);
				return m ? modelDefinition(m) : null;
			},
			refresh: (_, ctx) => refresh(ctx),
			invalidate: async () => {
				pending?.abort();
				verified.set("");
				if (gate.value) schedule.dueIn(60000);
				return null;
			},
		};
	});
	thingServer(host, FileProvider, {
		policy: {
			restrict: {
				runs: {
					prepared: obj({ root: str() }),
					prepare: async (): Promise<{ root: string }> => {
						throw invalid("args", "File only");
					},
					runsOf: ({ root }) => runsFor(root),
					recover,
				},
			},
		},
		values: [Listing, Cache],
		making: async ({ kept }) => {
			if (!kept) throw invalid("args", "Only the CLIProxyAPI config file creates this provider");
		},
		implement: ({ thing, self: o }) => {
			const listing = Listing.at(o, thing),
				catalog = o.get(Catalog, { thing }),
				cache = Cache.at(o, thing);
			return {
				info: o.derive(
					[catalog.available],
					([active]): ModelProviderInfo => ({
						providerType: PROVIDER,
						providerName: "CLIProxyAPI (file)",
						method: "api_key",
						status: active ? "signedIn" : "signInAgain",
						catalog: { kind: "listed" },
					}),
				),
				models: o.list("models", catalog.rows).value,
				modelsRefreshedAt: o.derive(
					[listing.value],
					([{ checkedAt }]): ModelsRefreshedAt =>
						checkedAt ? { kind: "refreshed", at: checkedAt } : { kind: "never" },
				),
				refreshModels: (_, ctx) => catalog.refresh({}, ctx),
				promptCache: cache.value,
				setPromptCache: (change, ctx) => setPromptCache(cache, change, ctx),
				authorize: async (_, ctx) => {
					try {
						return { auth: (await key(thing, ctx)).value };
					} catch (e) {
						if (!ctx.abortSignal?.aborted) await catalog.invalidate({}, ctx);
						throw e;
					}
				},
				signInAgain: async () => {
					throw invalid("args", "This account uses a file-managed key");
				},
			};
		},
	});
}
