// Enforce the limit on decoded bytes even for chunked or compressed responses.
export async function boundedJson(response: Response, limit: number): Promise<unknown> {
	const reader = response.body?.getReader();
	if (!reader) return null;
	const decoder = new TextDecoder();
	let text = "";
	let total = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) return JSON.parse(text + decoder.decode());
			total += value.byteLength;
			if (total > limit) {
				void reader.cancel().catch(() => {});
				throw new Error("Gateway response exceeds limit");
			}
			text += decoder.decode(value, { stream: true });
		}
	} finally {
		reader.releaseLock();
	}
}
