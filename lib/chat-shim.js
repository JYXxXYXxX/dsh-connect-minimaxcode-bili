/**
 * Loopback shim for the MiniMax Code (bili bridge fork) chat route.
 *
 * pi-ai's anthropic-messages client wants an Anthropic-shaped HTTP endpoint and
 * appends `/v1/messages` to the configured `baseUrl`. DSH's PiAiAdapter cannot
 * pass a per-request `fetch`, and its attribution headers are forced onto every
 * request, so the only place we can attach the bili tunnel is the network hop
 * itself. This shim terminates the Anthropic-shaped request on an ephemeral
 * 127.0.0.1 port and forwards it, unchanged, through the bili tunnel to the real
 * MiniMax Code gateway.
 *
 * Everything outside the chat route (catalog, oauth/token, membership, credit,
 * rate-limit, plan, device login, image generation and downloads) stays on its
 * original direct path — this module is used only by `createMinimaxCodeAdapter`.
 *
 * SECURITY (mirrors dsh-connect-doubao-plus's shim):
 *   * binds 127.0.0.1 only, on an ephemeral port;
 *   * Host header must name loopback (drops DNS-rebinding pages);
 *   * a browser-sent Origin must be loopback;
 *   * chat POSTs must carry a JSON content type;
 *   * request bodies are size-capped;
 *   * a per-process shared secret is compared in constant time (on a dedicated
 *     x-bili-shim-secret header), while the pi-ai-supplied Authorization header
 *     carrying the REAL MiniMax bearer is passed upstream unchanged.
 *
 * @module dsh-connect-minimaxcode-bili/chat-shim
 */

import { createServer } from "node:http";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { bridgeChatRequest } from "./bili-bridge.js";

/** Header the descriptor carries so the shim can authenticate the loopback hop. */
export const SHIM_SECRET_HEADER = "x-bili-shim-secret";

/** Placeholder shown in README/changelog; the real value is random per process. */
const SHIM_SECRET_PLACEHOLDER = "SHIM_SECRET";

/** Hostnames the inbound half will accept. */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
/** Cap on an inbound chat body. Chat prompts fit well below this. */
const MAX_BODY_BYTES = 16 * 1024 * 1024;
/** Per-process shared secret for the loopback hop. */
const SHARED_SECRET = randomBytes(32).toString("hex");

/** Strip a port and IPv6 brackets from a Host/Origin hostname. */
function hostnameOfHost(host) {
	let hostname = host.trim();
	if (hostname.startsWith("[")) {
		const end = hostname.indexOf("]");
		return end === -1 ? hostname : hostname.slice(0, end + 1);
	}
	const colon = hostname.lastIndexOf(":");
	if (colon !== -1 && /^\d+$/.test(hostname.slice(colon + 1))) hostname = hostname.slice(0, colon);
	return hostname;
}

/** The Host header must name loopback. */
function hostIsLoopback(host) {
	if (host === void 0 || host.trim() === "") return false;
	return LOOPBACK_HOSTS.has(hostnameOfHost(host));
}

/** A browser-sent Origin must be loopback; non-browser clients send none. */
function originIsLoopback(origin) {
	if (origin === void 0 || origin.trim() === "") return true;
	try {
		const { hostname } = new URL(origin);
		return LOOPBACK_HOSTS.has(hostname) || hostname === "::1";
	} catch {
		return false;
	}
}

/** Chat-completion POSTs must carry a JSON body type. */
function isJsonContentType(req) {
	const type = req.headers["content-type"];
	return typeof type === "string" && /^application\/json\b/i.test(type);
}

/** Constant-time comparison of the loopback hop secret. */
function secretMatches(provided) {
	if (typeof provided !== "string") return false;
	const expected = Buffer.from(SHARED_SECRET);
	const actual = Buffer.from(provided);
	return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Read a size-capped request body. Resolves undefined on over-limit or error. */
function readBody(req) {
	return new Promise((resolve) => {
		const chunks = [];
		let size = 0;
		let aborted = false;
		req.on("data", (chunk) => {
			if (aborted) return;
			size += chunk.length;
			if (size > MAX_BODY_BYTES) {
				aborted = true;
				resolve(void 0);
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => {
			if (!aborted) resolve(Buffer.concat(chunks));
		});
		req.on("error", () => {
			if (!aborted) resolve(void 0);
		});
	});
}

function writeError(res, status, message) {
	if (res.headersSent || res.destroyed) return;
	const body = JSON.stringify({ error: { message, type: "invalid_request_error" } });
	res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
	res.end(body);
}

/**
 * Join a base URL already carrying a path with the path pi-ai appended.
 *
 * pi-ai appends `/v1/messages` (and may preserve a base path). The real gateway
 * base is `https://<gateway>/mavis/api/v1/llm`, so the full upstream URL is
 * `.../mavis/api/v1/llm/v1/messages`. We keep whatever path pi-ai sent and only
 * substitute the origin/prefix, never drop it.
 */
function joinUpstreamUrl(realBaseUrl, incomingUrl) {
	const base = new URL(realBaseUrl);
	let suffix = incomingUrl?.startsWith("/") ? incomingUrl.slice(1) : String(incomingUrl ?? "v1/messages");
	// The shim's own origin is irrelevant; only the path pi-ai chose matters.
	try {
		const parsed = new URL(incomingUrl ?? "", "http://loopback.invalid");
		suffix = parsed.pathname.replace(/^\/+/, "");
		const query = parsed.search;
		const joined = new URL(`${base.pathname.replace(/\/$/, "")}/${suffix}${query}`, base.origin);
		return joined.toString();
	} catch {
		const joined = new URL(`${base.pathname.replace(/\/$/, "")}/${suffix}`, base.origin);
		return joined.toString();
	}
}

/**
 * Build the shim. Returns a synchronous `baseUrl()` for the model descriptors.
 *
 * @param options.resolveRealBaseUrl - () => string, the chatBaseUrl(region()) of this moment.
 */
export function createChatShim(options = {}) {
	const resolveRealBaseUrl = options.resolveRealBaseUrl;
	if (typeof resolveRealBaseUrl !== "function") throw new Error("chat shim needs resolveRealBaseUrl");

	const server = createServer((req, res) => {
		handle(req, res).catch((error) => {
			try {
				if (!res.headersSent) writeError(res, 502, error?.message ?? "chat shim failed");
				else res.destroy();
			} catch {
				res.destroy();
			}
		});
	});

	async function handle(req, res) {
		if (!hostIsLoopback(req.headers.host) || !originIsLoopback(req.headers.origin)) {
			writeError(res, 403, "loopback only");
			return;
		}
		// Read-only health probe; no secret is required and no upstream call is made.
		if (req.method === "GET" && (req.url === "/healthz" || req.url?.startsWith("/healthz?"))) {
			const body = JSON.stringify({ ok: true });
			res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
			res.end(body);
			return;
		}
		if (req.method !== "POST") {
			writeError(res, 405, "POST only");
			return;
		}
		if (!isJsonContentType(req)) {
			writeError(res, 415, "application/json required");
			return;
		}
		// Authenticate the loopback hop with a dedicated header. The regular
		// Authorization header carries the REAL MiniMax bearer and must survive
		// untouched into the bridged upstream request.
		if (!secretMatches(req.headers[SHIM_SECRET_HEADER])) {
			writeError(res, 401, "invalid shim secret");
			return;
		}
		const body = await readBody(req);
		if (body === void 0) {
			writeError(res, 413, "request body too large");
			return;
		}
		const realBaseUrl = resolveRealBaseUrl();
		const upstreamUrl = joinUpstreamUrl(realBaseUrl, req.url);
		// Forward every header as-is (authorization, x-api-key, anthropic-beta,
		// DSH attribution, ...). Only hop-by-hop and framing fields are dropped.
		const headers = {};
		for (const [key, value] of Object.entries(req.headers)) {
			if (value === void 0) continue;
			if (
				key === "host" || key === "connection" || key === "content-length" ||
				key === "transfer-encoding" || key === "expect" || key === SHIM_SECRET_HEADER
			) continue;
			headers[key] = value;
		}
		// bridgeChatRequest returns {url, headers}, rewriting the URL to the bili
		// tunnel and adding the four attribution headers. It fails open to the
		// original URL/headers when bili is unreachable or disabled.
		const bridged = await bridgeChatRequest(upstreamUrl, headers);
		const upstream = await fetch(bridged.url, {
			method: req.method,
			headers: bridged.headers,
			body,
			signal: req.aborted ? AbortSignal.abort() : void 0
		});
		res.statusCode = upstream.status;
		res.statusMessage = upstream.statusText;
		for (const [key, value] of upstream.headers.entries()) {
			if (key === "connection" || key === "transfer-encoding" || key === "content-length") continue;
			res.setHeader(key, value);
		}
		// SSE and ordinary JSON bodies are both passed through verbatim.
		if (upstream.body === null) {
			res.end();
			return;
		}
		const reader = upstream.body.getReader();
		try {
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				if (!res.write(value)) {
					await new Promise((resolve) => res.once("drain", resolve));
				}
			}
		} finally {
			reader.releaseLock?.();
		}
		res.end();
	}

	server.keepAliveTimeout = 65e3;
	server.headersTimeout = 66e3;
	server.requestTimeout = 6e4;
	const ready = new Promise((resolve, reject) => {
		server.once("listening", resolve);
		server.once("error", reject);
	});
	server.listen(0, "127.0.0.1");

	/** Stable origin for this shim; undefined until the socket is bound. */
	let address;
	const baseUrlSync = () => {
		if (address !== void 0) return address;
		const current = server.address();
		if (current === null || typeof current === "string") return void 0;
		address = `http://127.0.0.1:${current.port}`;
		return address;
	};
	/** Awaiting this always returns the origin, binding first if necessary. */
	const baseUrl = async () => {
		if (address === void 0) await ready.catch(() => {});
		return baseUrlSync();
	};

	return {
		baseUrl,
		baseUrlSync,
		token: () => SHARED_SECRET,
		ready,
		close: () => server.close()
	};
}

/** Header value pi-ai must send so the shim accepts the loopback hop. */
export function shimAuthorization(token) {
	return token;
}

/** Kept for parity with other shims and tests. */
export function hashSecret(value) {
	return createHash("sha256").update(value).digest("hex");
}
