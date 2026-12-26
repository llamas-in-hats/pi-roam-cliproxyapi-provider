// Internal destination binding. Never send this field to the server.
export const BINDING = "x-pi-cliproxy-origin";
export function boundOrigin(headers?: Record<string, string | null>) {
	return Object.entries(headers ?? {}).find(([name]) => name.toLowerCase() === BINDING)?.[1];
}
export function accessHeaders(headers?: Record<string, string | null>): Record<string, string> {
	const result: Record<string, string> = {};
	for (const [name, value] of Object.entries(headers ?? {})) {
		if (value && /^cf-access-client-(id|secret)$/i.test(name)) result[name] = value;
	}
	return result;
}
