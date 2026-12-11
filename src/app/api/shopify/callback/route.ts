import { NextResponse, type NextRequest } from "next/server";
import { completeInstall } from "@/lib/shopify/oauth";
import { rateLimit } from "@/lib/infra";
import { getSessionUser } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

/** Shopify OAuth redirect target. State, HMAC, and shop domain are verified inside completeInstall. */
export async function GET(req: NextRequest) {
  const limit = rateLimit(`shopify-callback:${req.headers.get("x-forwarded-for") ?? "unknown"}`, 30, 60_000);
  if (!limit.ok) return NextResponse.redirect(new URL("/shopify?status=error&message=rate_limited", req.url));

  const user = await getSessionUser();
  if (!user) return NextResponse.redirect(new URL("/login?next=/shopify", req.url));
  const result = await completeInstall(req.nextUrl.searchParams, user.id).catch(() => ({
    ok: false as const,
    error: "Could not finish connecting to Shopify. Check your app credentials and permissions, then try again.",
  }));
  const url = new URL("/shopify", req.url);
  if (result.ok) {
    url.searchParams.set("status", "connected");
  } else {
    url.searchParams.set("status", "error");
    url.searchParams.set("message", result.error.slice(0, 200));
  }
  return NextResponse.redirect(url);
}
