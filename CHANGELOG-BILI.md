# Changelog — dsh-connect-minimaxcode-bili (fork 0.1.0)

Fork of `dsh-connect-minimaxcode` 0.8.0 (MIT, © 2026 Jiafeng Xu), maintained by JYXxXYXxX (© 2026 JYXxXYXxX). Adds a bili tunnel to the text-chat route via a local loopback shim; every other endpoint stays direct.

All line numbers below refer to files in this package (`D:\Documents\deepseek-harness\default-workspace\minimax-bili-bridge\`) at fork version 0.1.0.

## New files

- `lib/chat-shim.js` (288 lines) — the loopback shim. Binds `127.0.0.1:0` (ephemeral port), accepts Anthropic-shaped POST `/v1/messages`, rewrites the upstream URL onto the real chat base, forwards body + headers through the bili tunnel, and streams the response (including SSE) back verbatim.
  - `:34` `SHIM_SECRET_HEADER = "x-bili-shim-secret"` — dedicated loopback-hop secret header (so the real MiniMax bearer in `authorization` is forwarded unchanged).
  - `:42` `MAX_BODY_BYTES = 16 * 1024 * 1024` — request-body cap.
  - `:44` per-process shared secret `randomBytes(32)`.
  - `:47-73` loopback Host/Origin checks (DNS-rebinding defence); `:75-79` JSON content type; `:81-87` constant-time secret comparison; `:89-113` capped body reader.
  - `:130-144` `joinUpstreamUrl()` — substitutes origin + base path onto the pi-ai path/query, preserving any path pi-ai appended: `https://<gw>/mavis/api/v1/llm` + `/v1/messages` → `https://<gw>/mavis/api/v1/llm/v1/messages`.
  - `:151` `createChatShim({resolveRealBaseUrl})` → `{baseUrl, baseUrlSync, token, ready, close}`.
  - `:166-245` request handler: GET `/healthz` probe (`:172`), POST-only + JSON + secret checks (`:178-192`), header forwarding that strips only hop-by-hop/framing fields (`:200-210`), `bridgeChatRequest()` call (`:214`), upstream `fetch` (`:215`), response-header copy (`:223`), SSE/JSON streaming via `getReader()` with drain backpressure (`:232-244`).
  - `:254` `server.listen(0, "127.0.0.1")`.
  - `:266-269` `baseUrl()` awaits the async port binding (Node 26: `server.address()` is null synchronously right after `listen(0)`).
- `lib/bili-bridge.js` (106 lines) — copied verbatim from `dsh-workbuddy-bili-bridge/lib/bili-bridge.js`; only the header doc was reworded for this fork (`:1-30`). Exports `bridgeChatRequest(upstreamUrl, headers)` → `{url, headers}`, rewriting to `<proxy>/bili/<upstreamUrl>` and adding the four heads `x-bili-plugin:1`, `x-bili-plugin-conversation:<sid>`, `x-bili-plugin-agent:main`, `x-bili-plugin-purpose:conversation` (`:87-99`). Fail-open (`:76-86`): `BILI_BRIDGE_ENABLED=0` or an unreachable bili proxy returns the original URL/headers. Env: `BILI_BRIDGE_PROXY` (default `http://127.0.0.1:18787`), `BILI_BRIDGE_SID` (pin id), `BILI_BRIDGE_MODE`, `BILI_BRIDGE_TTL_MS`.
- `lib/bin.js` (10 lines) — executable entry so the `bin` key resolves; re-exports `./index.js`.

## Fork identity

- `package.json`: `:2` name `dsh-connect-minimaxcode-bili`; `:5` version `0.1.0`; `:6` author `JYXxXYXxX`; `:4` description notes MIT upstream © 2026 Jiafeng Xu; `:39-46` repository/homepage/bugs → `github.com/JYXxXYXxX/dsh-connect-minimaxcode-bili`; `:53-55` `bin: {"dsh-connect-minimaxcode-bili": "lib/bin.js"}`; keywords gained `bili-bridge`, `loopback-shim`.
- `cordis.patch.yml`: `:5` `id: llm-minimaxcode-bili`; `:6` `name: dsh-connect-minimaxcode-bili`.
- `LICENSE`: `:3` upstream MIT © 2026 Jiafeng Xu preserved; `:4` fork modifications © 2026 JYXxXYXxX.
- `README.md` / `README.en.md`: `:1-12` fork notice at top (MIT upstream, bili bridge, loopback shim, four heads, env vars); install commands point to `github:JYXxXYXxX/dsh-connect-minimaxcode-bili` (`:117`, `:156` / `:117`, `:150`); version examples aligned to `0.1.0`. Upstream historical links retained.
- `locale/en.json` `:3-4`, `locale/zh.json` `:3-4`: `meta.title` → `DSH Connect MiniMax Code (bili bridge)`, descriptions note fork + bridge.

## Provider / namespace / route renames

- `lib/index.js`: `:239` `MINIMAXCODE_PROVIDER_ID = "minimaxcode-bili"`; `:2685`, `:2712` display name `MiniMax Code (bili bridge)`; `:2714` retry-policy key `dsh-connect-minimaxcode-bili retryPolicy`; `:1359-1366` credential/state filenames `.minimaxcode-bili-*`; `:2774-2794` web route paths `/plugins/dsh-connect-minimaxcode-bili/...`; `:2851` plugin `name = "dsh-connect-minimaxcode-bili"`; `:3999` `registerAdapter([MINIMAXCODE_PROVIDER_ID])`; `@module` docs + error strings + temp suffix renamed throughout.
- `lib/client.js`: `:18` `BUNDLE_NAME`, `:19` `NAMESPACE`, `:20-23` four route paths, `:31` `MINIMAX_PROVIDER_ID = "minimaxcode-bili"`, `:33`/`:143` display name — all renamed.
- `lib/index.d.ts`: `:160`, `:605`, `:679-681`, `:935`, `:937`, `:1481` provider id / module doc / route paths / declared plugin name — all renamed.

## Chat-route wiring (lib/index.js)

- `:11` import `createChatShim, SHIM_SECRET_HEADER` from `./chat-shim.js`.
- `:13-17` `BILI_SHIM_ENABLED` toggle (default on; `0`/`false` restores the original direct route).
- `:2552-2573` `toPiModel(model, baseUrl, authorization, shimSecret)` — now always attaches the loopback secret header alongside the real `authorization`, preserving the original bearer.
- `:2662-2746` `createMinimaxCodeAdapter()` — `:2670` creates the shim with `resolveRealBaseUrl: () => chatBaseUrl(options.region())` (the single real chat-base source); `:2672-2673` ephemeral shim URL; `:2674-2681` `buildModels()` returns `[]` until the port binds then maps to the shim URL; `:2722-2730` rebuilds provider models + route profiles once the port is bound; `:2741` `invalidate()` refreshes the shim URL; `:2744` `close()` tears down the shim.
- Direct routes untouched: catalog (e.g. `:65`), oauth/token (`:2881-2973`), membership/credit/ratelimit/plan (`:509-530` and following), device login/signin (`:2862-2934`), image generation (`:1575-1675` and following), image/video downloads; `lib/client.js` local routing unchanged.

## Validation performed

- `node --check` on all 5 JS files (`lib/bili-bridge.js`, `lib/bin.js`, `lib/chat-shim.js`, `lib/client.js`, `lib/index.js`) — all OK.
- `JSON.parse` on `package.json`, `locale/en.json`, `locale/zh.json` — all OK.
- grep for bare `dsh-connect-minimaxcode` (excluding `-bili`) — only upstream/copyright links remain (intentionally preserved).
- grep for quoted `"minimaxcode"` / `'minimaxcode'` provider id — none; all `minimaxcode-bili`.

## Known caveats

- Because `listen(0)` binds asynchronously, chat models are briefly empty on the first tick until `shim.baseUrl()` resolves and the provider/profiles rebuild (`:2725-2730`).
- Bili is fail-open: if `127.0.0.1:18787` is unreachable, chat goes directly to the real gateway with no bili attribution (unchanged from the workbuddy bridge).
- With `BILI_SHIM_ENABLED=0` the shim is not created and original direct routing is restored (bili bridge on the upstream hop still honours `BILI_BRIDGE_ENABLED=0`).
- The package was prepared only; it was NOT installed, no git init/commit/push, and no DSH profile was touched.
