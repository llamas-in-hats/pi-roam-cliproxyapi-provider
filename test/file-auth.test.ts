// From package/ (Node 26):
// node --permission --allow-fs-read="$PWD" --allow-fs-read=/tmp --allow-fs-write=/tmp --test --test-isolation=none test/file-auth.test.ts
import assert from "node:assert/strict";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { credentialFor, readCredentials } from "../file-auth.ts";

const GATEWAY = "https://gateway.example.org";
const readGatewayKey = async () => (await readCredentials(GATEWAY, false)).apiKey;

async function sandbox(t: TestContext) {
	const dir = await fs.mkdtemp(join(tmpdir(), "gateway-test-"));
	t.after(() => fs.rm(dir, { recursive: true, force: true }));
	const path = join(dir, "fixture");
	const open = fs.open;
	t.mock.method(fs, "open", (requested: string, flags: number) => {
		assert.equal(requested, credentialFor(false));
		assert.ok(flags & constants.O_NOFOLLOW);
		return open(path, flags);
	});
	return path;
}

const invalid = { message: "Gateway credentials unavailable or invalid." };
const fixture = JSON.stringify({ baseUrl: GATEWAY, apiKey: "test-only" });

test("refuses symlink traversal, pins the gateway and reads rotated keys without caching", async (t) => {
	const path = await sandbox(t);

	for (const suffix of ["", "/", "/v1", "/v1/"]) {
		const config = { baseUrl: GATEWAY + suffix, apiKey: `  test-only${suffix}  ` };
		await fs.writeFile(path, JSON.stringify(config), { mode: 0o600 });
		assert.equal(await readGatewayKey(), config.apiKey.trim());
	}
});

test("rejects missing, nonregular, exposed or wrong-owner credentials", async (t) => {
	const path = await sandbox(t);
	await assert.rejects(readGatewayKey(), invalid);
	await fs.mkdir(path, 0o700);
	await assert.rejects(readGatewayKey(), invalid);
	await fs.rmdir(path);
	await fs.writeFile(path, fixture, { mode: 0o600 });
	for (const mode of [0o640, 0o601]) {
		await fs.chmod(path, mode);
		await assert.rejects(readGatewayKey(), invalid);
	}
	await fs.chmod(path, 0o400);
	assert.equal(await readGatewayKey(), "test-only");
	t.mock.method(process as Required<Pick<NodeJS.Process, "getuid">>, "getuid", () => -1);
	await assert.rejects(readGatewayKey(), invalid);
});

test("rejects malformed data and untrusted URLs without exposing parser details", async (t) => {
	const path = await sandbox(t);
	for (const data of [
		"test-only malformed JSON",
		"null",
		"{}",
		JSON.stringify({ baseUrl: GATEWAY, apiKey: "  " }),
		JSON.stringify({ baseUrl: GATEWAY, apiKey: 123 }),
		JSON.stringify({ baseUrl: `${GATEWAY}.example.org`, apiKey: "test-only" }),
		JSON.stringify({ baseUrl: `${GATEWAY}/v2`, apiKey: "test-only" }),
	]) {
		await fs.writeFile(path, data, { mode: 0o600 });
		await assert.rejects(readGatewayKey(), invalid);
	}
});

test("limits credential size to 64 KiB and keys to 4096 visible ASCII characters", async (t) => {
	const path = await sandbox(t);
	const apiKey = "x".repeat(4096);
	const data = JSON.stringify({ baseUrl: GATEWAY, apiKey }).padEnd(65536);
	await fs.writeFile(path, data, { mode: 0o600 });
	assert.equal(await readGatewayKey(), apiKey);
	await fs.appendFile(path, " ");
	await assert.rejects(readGatewayKey(), invalid);
	for (const bad of [`${apiKey}x`, "a b", "a\r\nb", "a\x7fb", "aé"]) {
		await fs.writeFile(path, JSON.stringify({ baseUrl: GATEWAY, apiKey: bad }));
		await assert.rejects(readGatewayKey(), invalid);
	}
});
