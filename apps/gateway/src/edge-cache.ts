/**
 * Public rail data kept at Cloudflare's edge, one copy for every caller.
 *
 * Invariant: a stored reply is built here from its body and content type alone. Nothing about the caller it was first
 * fetched for (an origin, a cookie, a header) can reach the next one, but the random `request_id` that Hera writes in a body.
 */

/** `caches.default` is Cloudflare's, and the browser types this repo also loads do not know it. */
const edge = (): Cache => (caches as unknown as { readonly default: Cache }).default;

/** One address for one question, whatever order it was asked in. */
function keyOf(url: string): Request {
  const address = new URL(url);
  address.searchParams.sort();
  return new Request(address);
}

const reply = (body: BodyInit | null, type: string, cacheControl: string, extra: Record<string, string> = {}) =>
  new Response(body, { headers: { "content-type": type, "cache-control": cacheControl, ...extra } });

// lift-candidate: origin-free-edge-cache — store a reply rebuilt from an allow-list, and dress it per caller after
export async function readThrough(
  { url, seconds, ctx }: { readonly url: string; readonly seconds: number; readonly ctx: Pick<ExecutionContext, "waitUntil"> },
  fetchFresh: () => Promise<Response>,
): Promise<Response> {
  const key = keyOf(url);
  const forCaller = (body: BodyInit | null, type: string, cache: "hit" | "miss") =>
    reply(body, type, `private, max-age=${seconds}`, { "x-open-gbr-cache": cache });

  const held = await edge().match(key);
  if (held !== undefined) return forCaller(held.body, held.headers.get("content-type") ?? "", "hit");

  const fresh = await fetchFresh();
  if (fresh.status !== 200) return fresh;
  const body = await fresh.arrayBuffer();
  const type = fresh.headers.get("content-type") ?? "";
  // A reply that could not be stored is fetched again next time.
  ctx.waitUntil(edge().put(key, reply(body, type, `public, s-maxage=${seconds}`)).catch(() => undefined));
  return forCaller(body, type, "miss");
}
