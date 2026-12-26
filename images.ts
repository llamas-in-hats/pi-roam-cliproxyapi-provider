import type { Provider } from "@earendil-works/pi-roam/v1";
import { boundedJson } from "./bounded-json.ts";
import { IMAGE_API, IMAGE_ID } from "./image-model.ts";
import { accessHeaders, boundOrigin } from "./routes.ts";

const timeoutMs = 120_000;
const pngStart = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const pngEnd = Buffer.from("0000000049454e44ae426082", "hex");

function decodePng(payload: unknown, square: boolean): string | undefined {
	const data = (payload as { data?: { b64_json?: unknown }[] } | null)?.data;
	const encoded = Array.isArray(data) ? data[0]?.b64_json : undefined;
	if (typeof encoded !== "string" || encoded.length > 24 * 1024 * 1024) return undefined;
	const bytes = Buffer.from(encoded, "base64");
	if (
		bytes.length < 45 ||
		!bytes.subarray(0, pngStart.length).equals(pngStart) ||
		!bytes.subarray(-pngEnd.length).equals(pngEnd)
	)
		return undefined;
	// The gateway may render 1254×1254 for the 1K preset. Keep the original PNG without resampling.
	const width = bytes.readUInt32BE(16);
	const height = bytes.readUInt32BE(20);
	if (width < 1 || width > 2048 || height < 1 || height > 2048 || (square && height !== width)) return undefined;
	return encoded === bytes.toString("base64") ? encoded : undefined;
}

export const generateImages: NonNullable<Provider["generateImages"]> = async (model, context, options) => {
	const result = { api: IMAGE_API, provider: model.provider, model: IMAGE_ID, timestamp: Date.now() };
	const fail = (errorMessage: string, stopReason: "error" | "aborted" = "error") => ({
		...result,
		output: [],
		stopReason,
		errorMessage,
	});
	// Roam supplies the held definition and authorizes the provider per call. No env or file fallback.
	const key = options?.apiKey;
	if (!key || !/^[!-~]+$/.test(key)) return fail("Missing or invalid CLIProxyAPI credential.");
	const url = URL.parse(model.baseUrl);
	if (
		model.id !== IMAGE_ID ||
		model.api !== IMAGE_API ||
		!url ||
		url.username ||
		url.password ||
		url.search ||
		url.hash ||
		url.protocol !== "https:" ||
		!url.pathname.endsWith("/v1")
	) {
		return fail("Invalid CLIProxyAPI image model or endpoint.");
	}
	const bound = boundOrigin(options?.headers);
	if ((bound || Object.keys(accessHeaders(options?.headers)).length) && (!bound || model.baseUrl !== `${bound}/v1`))
		return fail("Unexpected Access destination");
	const parts: string[] = [];
	for (const block of context.input) {
		if (block.type !== "text") return fail("CLIProxyAPI Image accepts text prompts only.");
		parts.push(block.text);
	}
	const prompt = parts.join("\n").trim();
	if (!prompt) return fail("CLIProxyAPI Image needs a non-empty prompt.");
	if ((options?.size && options.size !== "1K") || (options?.aspectRatio && options.aspectRatio !== "1:1")) {
		return fail("CLIProxyAPI Image only supports square 1K images.");
	}
	const requested = options?.timeoutMs ?? timeoutMs;
	const duration = Number.isInteger(requested) && requested > 0 ? Math.min(requested, timeoutMs) : timeoutMs;
	const deadline = AbortSignal.timeout(duration);
	const signal = options?.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
	try {
		signal.throwIfAborted();
		const send = options?.fetch ?? globalThis.fetch;
		const response = await send(`${model.baseUrl}/images/generations`, {
			method: "POST",
			redirect: "error",
			signal,
			headers: {
				...(model.baseUrl === `${boundOrigin(options?.headers)}/v1` ? accessHeaders(options?.headers) : {}),
				Authorization: `Bearer ${key}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				model: IMAGE_ID,
				prompt,
				n: 1,
				size: "1024x1024",
				quality: "low",
				output_format: "png",
			}),
		});
		if (!response.ok) {
			void response.body?.cancel().catch(() => {});
			return fail(`CLIProxyAPI Image request failed (HTTP ${response.status}).`);
		}
		const data = decodePng(await boundedJson(response, 26 * 1024 * 1024), options?.aspectRatio === "1:1");
		signal.throwIfAborted();
		if (!data) return fail("CLIProxyAPI Image returned an invalid PNG or unexpected dimensions.");
		return { ...result, stopReason: "stop", output: [{ type: "image", mimeType: "image/png", data }] };
	} catch {
		if (options?.signal?.aborted) return fail("CLIProxyAPI Image request cancelled.", "aborted");
		if (deadline.aborted) return fail(`CLIProxyAPI Image request timed out after ${duration} ms.`);
		return fail("CLIProxyAPI Image could not complete the gateway request.");
	}
};
