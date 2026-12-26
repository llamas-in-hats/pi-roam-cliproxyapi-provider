// Use an ephemeral loopback certificate. Trust it only in the test processes.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "cpa-tls-"));
const cert = join(dir, "cert.pem"),
	key = join(dir, "key.pem");
try {
	execFileSync("openssl", [
		"req",
		"-x509",
		"-newkey",
		"ec",
		"-pkeyopt",
		"ec_paramgen_curve:prime256v1",
		"-nodes",
		"-days",
		"1",
		"-subj",
		"/CN=localhost",
		"-addext",
		"subjectAltName=IP:127.0.0.1",
		"-keyout",
		key,
		"-out",
		cert,
	]);
	const register = ["--import", "@earendil-works/pi-roam/v1/testing/register"];
	execFileSync(process.execPath, [...register, "--test", "--test-timeout=120000", "test/*.test.ts"], {
		stdio: "inherit",
		env: { ...process.env, NODE_EXTRA_CA_CERTS: cert, CPA_TEST_TLS_DIR: dir },
	});
	execFileSync(
		process.execPath,
		["--permission", "--allow-fs-read=.", ...register, "--test", "--test-isolation=none", "test/image.test.mjs"],
		{ stdio: "inherit" },
	);
} finally {
	rmSync(dir, { force: true, recursive: true });
}
