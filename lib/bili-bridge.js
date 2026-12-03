/**
 * bili tunnel bridge for dsh-connect-minimaxcode-bili.
 *
 * Rewrites an upstream chat URL to the local bili proxy's `/bili/` tunnel so
 * the request is attributed to the live DSH conversation and bili can own
 * context compaction. Deliberately narrow: it touches only the outbound chat
 * URL/headers, never `globalThis.fetch` (billion-context installs that as a
 * guarded accessor and re-chains any third-party fetch). Copied from the
 * workbuddy bridge; behaviour is unchanged.
 *
 * Modes (`BILI_BRIDGE_MODE`):
 *   plugin (default) - attach `x-bili-plugin` + `x-bili-plugin-conversation`
 *                      (attribution) AND `x-bili-plugin-agent: main` +
 *                      `x-bili-plugin-purpose: conversation` so bili treats the
 *                      WB chat stream as a real conversation turn instead of a
 *                      side request. Without the last two, bili demotes the
 *                      request to a side lane that bypasses compression and
 *                      rejects large bodies with 413.
 *   wire             - no plugin marker, so bili's wire layer injects its
 *                      compression tools into the request itself.
 *
 * Env:
 *   BILI_BRIDGE_PROXY    proxy origin, default http://127.0.0.1:18787
 *   BILI_BRIDGE_ENABLED  set to "0" to bypass the bridge entirely
 *   BILI_BRIDGE_MODE     "plugin" (default) or "wire"
 *   BILI_BRIDGE_TTL_MS   conversation-id cache TTL, default 5000
 *   BILI_BRIDGE_SID      pin the conversation id explicitly (recommended when
 *                        more than one DSH session is live; `fallback=latest`
 *                        can drift to another recently active session). Obtain
 *                        it from GET http://127.0.0.1:18787/__bili/plugin/status?conversationId=dsh&fallback=latest
 *
 * Fail-open: if bili is unreachable the original URL and headers are returned
 * unchanged, so chat still works without the proxy.
 */

const DEFAULT_PROXY = "http://127.0.0.1:18787";
const STATUS_PATH = "/__bili/plugin/status?conversationId=dsh&fallback=latest";

let cache = { sid: void 0, at: 0 };

function proxyBase() {
	const raw = process.env.BILI_BRIDGE_PROXY?.trim();
	if (!raw) return DEFAULT_PROXY;
	try {
		const url = new URL(raw);
		return url.protocol === "http:" || url.protocol === "https:" ? `${url.protocol}//${url.host}` : DEFAULT_PROXY;
	} catch {
		return DEFAULT_PROXY;
	}
}

function cacheTtl() {
	const raw = Number(process.env.BILI_BRIDGE_TTL_MS);
	return Number.isFinite(raw) && raw >= 0 ? raw : 5000;
}

/** Current bili conversation id for the live DSH session. */
async function currentConversationId(proxy) {
	const pinned = process.env.BILI_BRIDGE_SID?.trim();
	if (pinned) return pinned;
	const now = Date.now();
	if (cache.sid !== void 0 && now - cache.at < cacheTtl()) return cache.sid;
	const response = await fetch(`${proxy}${STATUS_PATH}`, {
		signal: AbortSignal.timeout(3000)
	});
	if (!response.ok) throw new Error(`bili status ${response.status}`);
	const json = await response.json();
	const sid = json?.conversationId;
	if (typeof sid !== "string" || sid === "") throw new Error("bili status has no conversationId");
	cache = { sid, at: now };
	return sid;
}

/**
 * Rewrite one outbound chat request. Returns {url, headers}.
 * Never throws to the caller: any bridge failure falls back to direct upstream.
 */
export async function bridgeChatRequest(upstreamUrl, headers) {
	if (process.env.BILI_BRIDGE_ENABLED === "0") return { url: upstreamUrl, headers };
	const proxy = proxyBase();
	const mode = (process.env.BILI_BRIDGE_MODE || "plugin").toLowerCase();
	let sid;
	try {
		sid = await currentConversationId(proxy);
	} catch {
		return { url: upstreamUrl, headers };
	}
	const nextHeaders = { ...headers };
	if (mode === "plugin") {
		nextHeaders["x-bili-plugin"] = "1";
		nextHeaders["x-bili-plugin-conversation"] = sid;
		// bili demotes any plugin-mode request whose agent is not "main" to a
		// "side lane" that bypasses compression by design. The chat stream is
		// the real conversation turn, so declare it as main and give it the
		// conversation purpose; otherwise even small requests are stripped of
		// bili tools and large ones are rejected with 413.
		nextHeaders["x-bili-plugin-agent"] = "main";
		nextHeaders["x-bili-plugin-purpose"] = "conversation";
	}
	return { url: `${proxy}/bili/${upstreamUrl}`, headers: nextHeaders };
}

/** Exposed for diagnostics/tests. */
export function resetBridgeCache() {
	cache = { sid: void 0, at: 0 };
}
