const worker = {
  async fetch(request, env, context) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/_next/static/")) return new Response(null, { status: 404 });
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
    }

    const key = new Request(url);
    let asset = await caches.default.match(key);
    if (!asset) {
      const upstream = new URL(env.ASSET_ORIGIN);
      upstream.pathname = url.pathname;
      upstream.search = url.search;
      const response = await fetch(upstream, { redirect: "manual" });
      const policy = response.headers.get("Cache-Control") ?? "";
      if (response.status !== 200 || !/\bimmutable\b/i.test(policy)
          || /\b(?:private|no-store|no-cache)\b/i.test(policy) || response.headers.has("Set-Cookie")) {
        return new Response(null, { status: response.status === 404 ? 404 : 502 });
      }
      asset = new Response(response.body, response);
      asset.headers.set("Access-Control-Allow-Origin", "*");
      context.waitUntil(caches.default.put(key, asset.clone()).catch(() => {
        console.error("Static asset cache write failed");
      }));
    }

    return request.method === "HEAD" ? new Response(null, asset) : asset;
  },
};

export default worker;
