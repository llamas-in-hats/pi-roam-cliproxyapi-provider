# pi-roam-cliproxyapi-provider

**English** | [简体中文](./README.zh-Hans.md)

A native [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) model provider for **Pi Roam**. Connect your gateway to see its models in the session model picker without editing `models.json`. The plugin supports streaming responses, tool calls, image input, reasoning effort, and service tiers.

## File-managed providers (Linux and macOS)

This is a downstream build of [ipfans/pi-roam-cliproxyapi-provider](https://github.com/ipfans/pi-roam-cliproxyapi-provider) 0.1.0. The plugin ID is unchanged: install it **instead of**, not alongside, upstream. Install on the Roam server (or run `pi-roam plugin install "$PWD"` from a reviewed checkout):

```sh
pi-roam plugin install git:github.com/llamas-in-hats/pi-roam-cliproxyapi-provider
```

Run `pi-roam paths` to locate that instance's config directory.

Copy `config.example.json` there as `com.acgso.cliproxyapi.json`. Declare only the provider you need. Replace the example origin with your HTTPS origin (no trailing slash, credentials, path or query). The origin must also match the credentials file. `~` means the server user's home. Use a private directory (0700) and a regular, owner-only JSON file (0600), not a symlink. Never commit the credentials file.

| Provider key | Credentials file | Fields | Chat path |
|---|---|---|---|
| `cloudflare` | `~/.config/roam-cliproxy/cloudflare.json` | `baseUrl`, `apiKey`, `clientId`, `clientSecret` | `/v1/responses` |
| `gateway` | `~/.pi/agent/cliproxyapi.json` | `baseUrl`, `apiKey` | `/backend-api/codex/responses` |

For direct HTTPS replace the `cloudflare` key with `gateway` and set `credentialFile` to the corresponding path. Both provider keys can coexist; no automatic fallback. `apiKey` is a dedicated CLIProxyAPI client key, never an admin key. `clientId` and `clientSecret` are the Cloudflare Access service token pair. Use separate credentials per recipient. Rotate credentials by replacing the file; refresh discovery in Settings. Removing a declaration does not revoke the keys.

Both modes require `/v1/models?client_version=pi`. Image generation needs `/v1/images/generations`. Decisions are not offered through Access. Interactive sign-in is independent of file-managed providers. Providers are global subject to Roam policy.

Roam's native Model tools can use `gpt-image-2.6` with this provider's address and sign-in. The typed model is offered once even if discovery omits it; the gateway must support the endpoint. All `gpt-image-*` IDs are excluded from chat. Send text only; omit size and aspect ratio or choose `1K` and `1:1`. Each call requests one low-quality 1024×1024 PNG with a 120-second limit. The gateway may return a different size (observed: 1254×1254 and 1536×1024). An explicit 1:1 requires a square. Otherwise the adapter accepts PNG dimensions from 1 to 2048 pixels per side, with up to 24 MiB of base64, and passes the output through unchanged. Zero displayed cost is not a pricing guarantee.

## Development

With Node 26.15.1+, npm and OpenSSL installed, run `npm ci`, `npm run check`, `npm test` and `npm run test:page`. Tests use mock gateways and a temporary loopback certificate, not real credentials.

## License

Copyright (c) 2026 ipfans. Licensed under [MIT + NO CLAUDE (MITNC-1.0)](./LICENSE).

The original portions of `pi-cliproxyapi-provider` remain under their [upstream MIT license](./THIRD_PARTY_NOTICES.md).
