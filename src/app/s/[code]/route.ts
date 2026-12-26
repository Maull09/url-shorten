import { getPreferredLocale, type Locale } from "@/i18n/config";
import { getMessages } from "@/i18n/messages";
import { cacheDestination, enqueueClick, findDestination, invalidateDestination, readCachedDestination } from "@/lib/clicks";
import { findLink, recordLinkVisit } from "@/lib/links";
import { getRequestOrigin } from "@/lib/request-origin";
import { SHORT_CODE_PATTERN, validateTargetUrl } from "@/lib/url";

export const runtime = "nodejs";

function errorResponse(status: 404 | 503, locale: Locale) {
  const messages = getMessages(locale);
  const message = status === 404
    ? messages.redirect.notFound
    : messages.redirect.unavailable;

  return new Response(`${message}\n\n${messages.redirect.create}: /${locale}`, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Language": locale,
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex",
    },
  });
}

async function resolveRedirect(request: Request, code: string) {
  const origin = getRequestOrigin(request);
  if (request.method === "GET" && process.env.CLICK_QUEUE_ENABLED === "true") {
    const cached = await readCachedDestination(code);
    if (cached) {
      const target = validateTargetUrl(cached.target_url, origin);
      if (await enqueueClick(code, cached.generation)) return target;
      await invalidateDestination(code);
    }

    const destination = await findDestination(code);
    if (!destination) return null;
    const target = validateTargetUrl(destination.target_url, origin);
    if (!await enqueueClick(code, destination.generation)) return null;
    await cacheDestination(code, destination);
    return target;
  }

  const destination = await findLink(code);
  if (!destination) return null;
  const target = validateTargetUrl(destination, origin);
  if (request.method === "GET" && !await recordLinkVisit(code, destination)) return null;
  return target;
}

export async function GET(request: Request, context: { params: Promise<{ code: string }> }) {
  const locale = getPreferredLocale(request.headers.get("accept-language"));
  const { code } = await context.params;

  if (!SHORT_CODE_PATTERN.test(code)) return errorResponse(404, locale);

  try {
    const targetUrl = await resolveRedirect(request, code);
    if (!targetUrl) return errorResponse(404, locale);

    return new Response(null, {
      status: 302,
      headers: { Location: targetUrl, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
    });
  } catch {
    return errorResponse(503, locale);
  }
}

export async function HEAD(request: Request, context: { params: Promise<{ code: string }> }) {
  const response = await GET(request, context);
  return new Response(null, { status: response.status, headers: response.headers });
}
