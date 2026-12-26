import { constants } from "node:fs";
import fs from "node:fs/promises";

import { homedir } from "node:os";
import { join } from "node:path";
import { BINDING } from "./routes.ts";
export const credentialFor = (edge: boolean) =>
	join(homedir(), edge ? ".config/roam-cliproxy/cloudflare.json" : ".pi/agent/cliproxyapi.json");
export type Credentials = { apiKey: string; headers?: Record<string, string> };
const maxBytes = 64 * 1024;

/** The credentials file must independently agree with the declared HTTPS origin. */
export async function readCredentials(root: string, edge: boolean): Promise<Credentials> {
	const allowedBases = new Set([root, `${root}/`, `${root}/v1`, `${root}/v1/`]);
	const credential = credentialFor(edge);
	try {
		// Don't block on a FIFO. Inspect the same descriptor we read, not the path.
		const file = await fs.open(credential, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		try {
			const stat = await file.stat();
			if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) throw new Error();
			if (stat.size > maxBytes) throw new Error();
			// Bound the read even if the file grows after stat().
			const data = Buffer.alloc(stat.size + 1);
			let offset = 0;
			while (offset < data.length) {
				const { bytesRead } = await file.read(data, offset, data.length - offset);
				if (!bytesRead) break;
				offset += bytesRead;
			}
			if (offset !== stat.size) throw new Error();
			const config: { baseUrl?: unknown; apiKey?: unknown; clientId?: unknown; clientSecret?: unknown } = JSON.parse(
				data.toString("utf8", 0, offset),
			);
			if (
				typeof config?.baseUrl !== "string" ||
				(edge ? config.baseUrl !== root : !allowedBases.has(config.baseUrl))
			)
				throw new Error();
			const key = typeof config.apiKey === "string" ? config.apiKey.trim() : "";
			if (!/^[!-~]{1,4096}$/.test(key)) throw new Error();
			if (!edge) return { apiKey: key, headers: { [BINDING]: root } };
			const { clientId, clientSecret } = config;
			if (
				typeof clientId !== "string" ||
				typeof clientSecret !== "string" ||
				!/^[-a-zA-Z0-9]+\.access$/.test(clientId) ||
				!/^[!-~]{1,4096}$/.test(clientSecret)
			)
				throw new Error();
			return {
				apiKey: key,
				headers: { [BINDING]: root, "CF-Access-Client-Id": clientId, "CF-Access-Client-Secret": clientSecret },
			};
		} finally {
			await file.close();
		}
	} catch {
		// Neither filesystem paths nor JSON parser excerpts belong in provider errors.
		throw new Error("Gateway credentials unavailable or invalid.");
	}
}
