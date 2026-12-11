import { NextResponse, type NextRequest } from "next/server";
import { handleShopifyWebhook } from "@/lib/shopify/webhooks";
import { rateLimit } from "@/lib/infra";

export const dynamic = "force-dynamic";

/**
 * Shopify webhook receiver. Verifies X-Shopify-Hmac-Sha256 against the RAW body
 * before parsing, then processes idempotently keyed by X-Shopify-Webhook-Id.
 */
export async function POST(req: NextRequest) {
  const limit = rateLimit(`shopify-webhook:${req.headers.get("x-shopify-shop-domain") ?? "unknown"}`, 600, 60_000);
  if (!limit.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });

  const webhookId = req.headers.get("x-shopify-webhook-id");
  const topic = req.headers.get("x-shopify-topic");
  const shop = req.headers.get("x-shopify-shop-domain");
  if (!webhookId || !topic || !shop) return NextResponse.json({ error: "missing_headers" }, { status: 400 });

  const outcome = await handleShopifyWebhook({
    webhookId, topic, shopDomain: shop, rawBody: await req.text(),
    signature: req.headers.get("x-shopify-hmac-sha256"),
  });
  if (outcome === "invalid_signature" || outcome === "unknown_shop") {
    return NextResponse.json({ error: "invalid_signature" }, { status: 401 });
  }
  if (outcome === "invalid_json") return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  if (outcome === "failed") {
    // 500 makes Shopify retry; the dedupe marker was released so the retry is processed.
    return NextResponse.json({ outcome }, { status: 500 });
  }
  return NextResponse.json({ outcome }, { status: 200 });
}
