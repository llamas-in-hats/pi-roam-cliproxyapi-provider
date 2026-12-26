import assert from "node:assert/strict";
import test from "node:test";
import { crc32, deflateSync } from "node:zlib";
import "../server.ts";
import { modelDefinition, typedModelInfo } from "@earendil-works/pi-roam/v1/server/providers";
import { DEFAULT_ADDRESS, serverRoot } from "../address.ts";
import { offeredModel, offeredModels, parseCatalog } from "../catalog.ts";
import { requests } from "../worker.ts";

const root = serverRoot("https://mock.invalid/prefix/backend-api/");
const id = "gpt-image-2.6";
const model = modelDefinition(offeredModel(root, [], id));
const worker = await requests();
const key = "mock-key";
const input = [
	{ type: "text", text: " hello" },
	{ type: "text", text: "world " },
];
const call = (fetch, opts = {}, blocks = input, target = model) =>
	worker.generateImages(target, { input: blocks }, { apiKey: key, fetch, ...opts });
function u32(value) {
	const b = Buffer.alloc(4);
	b.writeUInt32BE(value);
	return b;
}
function chunk(name, data) {
	const p = Buffer.concat([Buffer.from(name), data]);
	return Buffer.concat([u32(data.length), p, u32(crc32(p))]);
}
function png(size, height = size) {
	return Buffer.concat([
		Buffer.from("89504e470d0a1a0a", "hex"),
		chunk("IHDR", Buffer.concat([u32(size), u32(height), Buffer.from([8, 0, 0, 0, 0])])),
		chunk("IDAT", deflateSync(Buffer.alloc(height * (size + 1)))),
		chunk("IEND", Buffer.alloc(0)),
	]).toString("base64");
}
const data = png(1024);
const reply = (b64_json) => Response.json({ data: [{ b64_json }] });
test("sandbox: no network permission", () => assert.equal(process.permission.has("net"), false));
test("typed offer once, including absent, hidden, fallback, cached and duplicate rows", () => {
	const rows = [
		{ id },
		{ id: "gpt-image-1" },
		{ id: "GPT-IMAGE-3" },
		{ slug: id },
		{ slug: "alias", id: "gpt-image-4" },
		{ id: "chat", input_modalities: ["image"] },
		{ id: "decision", supports_decisions: true },
	];
	for (const payload of [rows, { models: rows }, { data: rows }]) {
		const entries = parseCatalog(payload);
		assert.deepEqual(
			entries.map((e) => e.id),
			["chat", "decision"],
		);
		entries.push({ ...entries[0], id }, { ...entries[0], id: "gpt-image-old" });
		const offers = offeredModels(root, entries);
		assert.deepEqual(
			offers.map((m) => m.id),
			["chat", "decision", id],
		);
		assert.deepEqual(offers[0].input, ["text", "image"]);
		assert.equal(offers[1].type, "classifier");
		assert.equal(offeredModel(root, entries, "gpt-image-old"), undefined);
		assert.deepEqual(offeredModel(root, entries, id), model);
	}
	assert.deepEqual(offeredModels("", []), []);
	assert.deepEqual(offeredModels(root, parseCatalog([{ id, visibility: "hide" }])), [model]);
	assert.deepEqual(typedModelInfo(model), {
		type: "image",
		model: id,
		name: "GPT Image 2.6",
		input: ["text"],
		output: ["image"],
	});
});
test("worker: exact request, held endpoint, literal key, no header overrides, PNG", async () => {
	let count = 0;
	const result = await call(
		async (url, init) => {
			count++;
			assert.equal(url, "https://mock.invalid/prefix/v1/images/generations");
			assert.equal(init.redirect, "error");
			assert.equal(init.method, "POST");
			assert.deepEqual(init.headers, { Authorization: `Bearer ${key}`, "Content-Type": "application/json" });
			assert.deepEqual(JSON.parse(init.body), {
				model: id,
				prompt: "hello\nworld",
				n: 1,
				size: "1024x1024",
				quality: "low",
				output_format: "png",
			});
			return reply(data);
		},
		{ size: "1K", aspectRatio: "1:1", headers: { Authorization: "bad" } },
	);
	assert.equal(result.stopReason, "stop", result.errorMessage);
	assert.equal(count, 1);
	assert.deepEqual(result.output, [{ type: "image", mimeType: "image/png", data }]);
});
test("invalid input and pre-cancel never dispatch", async () => {
	let count = 0;
	const fetch = () => {
		count++;
	};
	for (const args of [
		[{ size: "2K" }],
		[{ aspectRatio: "2:1" }],
		[{ apiKey: "" }],
		[{}, []],
		[{}, [{ type: "image" }]],
		[{}, input, { ...model, id: "other" }],
	])
		assert.equal((await call(fetch, ...args)).stopReason, "error");
	assert.equal((await call(fetch, { signal: AbortSignal.abort() })).stopReason, "aborted");
	assert.equal(count, 0);
});
test("no redirects, raw errors or malformed PNGs", async () => {
	for (const fetch of [
		() => new Response(key, { status: 302 }),
		() => new Response(key, { status: 401 }),
		() => new Response(key),
		() => {
			throw Error(key);
		},
		() => reply("abc"),
		() => reply(`${data} `),
		() => reply(png(1024, 2049)),
		() => reply(png(2049)),
		() => reply(png(0)),
		() => reply(data.slice(0, -20)),
	]) {
		const result = await call(fetch);
		assert.equal(result.stopReason, "error");
		assert.deepEqual(result.output, []);
		assert(!JSON.stringify(result).includes(key));
	}
});
test("deadline enforced even on slow mock", async () => {
	const result = await call(
		async () => {
			await new Promise((resolve) => setTimeout(resolve, 20));
			return reply(data);
		},
		{ timeoutMs: 1 },
	);
	assert.match(result.errorMessage, /timed out/);
});
test("HTTPS only: default, bare host, configuration, cached HTTP, direct worker", async () => {
	assert.match(DEFAULT_ADDRESS, /^https:\/\//);
	assert.equal(serverRoot("gateway.invalid:8317/v1"), "https://gateway.invalid:8317");
	for (const address of [
		"http://mock.invalid",
		"http://127.0.0.1:8317",
		"https://key@mock.invalid",
		"https://mock.invalid/?key",
	])
		assert.equal(serverRoot(address), undefined);
	assert.deepEqual(offeredModels("http://mock.invalid", []), []);
	let calls = 0;
	const result = await call(
		() => {
			calls++;
		},
		{},
		input,
		{ ...model, baseUrl: "http://mock.invalid/v1" },
	);
	assert.equal(result.stopReason, "error");
	assert.equal(calls, 0);
});

test("gateway 1254 square PNG passes unchanged for 1K request", async () => {
	const actual = png(1254);
	const result = await call(async (_, init) => {
		assert.equal(JSON.parse(init.body).size, "1024x1024");
		return reply(actual);
	});
	assert.equal(result.stopReason, "stop");
	assert.equal(result.output[0].data, actual);
});
test("Access credentials follow only the pinned origin, explicit square stays strict", async () => {
	const headers = {
		"x-pi-cliproxy-origin": "https://proxy.example.org",
		"CF-Access-Client-Id": "fake.access",
		"CF-Access-Client-Secret": "fake-secret",
	};
	const edge = { ...model, baseUrl: "https://proxy.example.org/v1" };
	const landscape = png(1536, 1024);
	const result = await call(
		(_, opts) => {
			assert.equal(opts.headers["CF-Access-Client-Secret"], "fake-secret");
			return reply(landscape);
		},
		{ headers },
		input,
		edge,
	);
	assert.equal(result.output[0].data, landscape);
	assert.equal((await call(() => reply(landscape), { aspectRatio: "1:1" })).stopReason, "error");
	let sent = false;
	assert.equal(
		(
			await call(
				() => {
					sent = true;
					return reply(data);
				},
				{ headers },
			)
		).stopReason,
		"error",
	);
	assert.equal(sent, false);
	await assert.rejects(worker.classify(edge, {}, { headers }), /unavailable/);
});
