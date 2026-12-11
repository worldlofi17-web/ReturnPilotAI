import "server-only";
import { and, count, eq, gte, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { orders, returnItems, returnRequests } from "@/db/schema";
import { pct } from "@/lib/utils";

export type RangeKey = "today" | "7d" | "30d" | "90d" | "custom";

/** Resolves a date-range preset to [from, to] (UTC day boundaries). */
export function resolveRange(input: { range?: string; from?: string; to?: string }): { from: Date; to: Date; key: RangeKey; label: string } {
  const now = new Date();
  const endOfToday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 23, 59, 59, 999));
  const startOfToday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const daysAgo = (n: number) => new Date(startOfToday.getTime() - (n - 1) * 86400000);
  const key = (["today", "7d", "30d", "90d", "custom"] as const).includes(input.range as RangeKey) ? (input.range as RangeKey) : "30d";
  if (key === "custom" && input.from && input.to) {
    const from = new Date(`${input.from}T00:00:00Z`);
    const to = new Date(`${input.to}T23:59:59.999Z`);
    if (!Number.isNaN(from.getTime()) && !Number.isNaN(to.getTime()) && from <= to) {
      return { from, to, key, label: `${input.from} to ${input.to}` };
    }
  }
  const map: Record<Exclude<RangeKey, "custom">, { from: Date; label: string }> = {
    today: { from: startOfToday, label: "Today" },
    "7d": { from: daysAgo(7), label: "Last 7 days" },
    "30d": { from: daysAgo(30), label: "Last 30 days" },
    "90d": { from: daysAgo(90), label: "Last 90 days" },
  };
  const preset = map[key === "custom" ? "30d" : key];
  return { from: preset.from, to: endOfToday, key: key === "custom" ? "30d" : key, label: preset.label };
}

const dateOnly = (d: Date) => d.toISOString().slice(0, 10);

export async function getDashboardData(storeId: string, range: { from: Date; to: Date }) {
  const base = and(eq(returnRequests.storeId, storeId), gte(returnRequests.requestedAt, range.from), lte(returnRequests.requestedAt, range.to));

  const [[totals], [orderTotal], daily, monthly, reasons, products] = await Promise.all([
    db
      .select({
        total: count(),
        pending: sql<number>`count(*) filter (where ${returnRequests.status} in ('new','under_review','pending_approval'))::int`,
        approved: sql<number>`count(*) filter (where ${returnRequests.status} in ('approved','pickup_pending','completed'))::int`,
        rejected: sql<number>`count(*) filter (where ${returnRequests.status} = 'rejected')::int`,
        eligible: sql<number>`count(*) filter (where ${returnRequests.eligibility} = 'eligible')::int`,
      })
      .from(returnRequests)
      .where(base),
    db
      .select({ n: count() })
      .from(orders)
      .where(and(eq(orders.storeId, storeId), gte(orders.orderCreatedAt, range.from), lte(orders.orderCreatedAt, range.to))),
    db
      .select({ day: sql<string>`to_char(${returnRequests.requestedAt} at time zone 'UTC', 'YYYY-MM-DD')`, n: count() })
      .from(returnRequests)
      .where(base)
      .groupBy(sql`1`)
      .orderBy(sql`1`),
    db
      .select({ month: sql<string>`to_char(${returnRequests.requestedAt} at time zone 'UTC', 'YYYY-MM')`, n: count() })
      .from(returnRequests)
      .where(and(eq(returnRequests.storeId, storeId)))
      .groupBy(sql`1`)
      .orderBy(sql`1`),
    db
      .select({ reason: sql<string>`coalesce(${returnRequests.reasonCategory}, 'unspecified')`, n: count() })
      .from(returnRequests)
      .where(base)
      .groupBy(sql`1`)
      .orderBy(sql`2 desc`),
    db
      .select({ title: returnItems.productTitle, n: sql<number>`sum(${returnItems.quantity})::int` })
      .from(returnItems)
      .innerJoin(returnRequests, eq(returnRequests.id, returnItems.returnRequestId))
      .where(and(eq(returnItems.storeId, storeId), gte(returnRequests.requestedAt, range.from), lte(returnRequests.requestedAt, range.to)))
      .groupBy(returnItems.productTitle)
      .orderBy(sql`2 desc`)
      .limit(8),
  ]);

  const decisions = {
    approved: totals?.approved ?? 0,
    rejected: totals?.rejected ?? 0,
    pending: totals?.pending ?? 0,
  };

  const dailyMap = new Map(daily.map((d) => [d.day, d.n]));
  const series: Array<{ date: string; requests: number }> = [];
  for (let t = range.from.getTime(); t <= range.to.getTime(); t += 86400000) {
    const key = dateOnly(new Date(t));
    series.push({ date: key, requests: dailyMap.get(key) ?? 0 });
  }

  return {
    totals: { total: totals?.total ?? 0, pending: totals?.pending ?? 0, approved: totals?.approved ?? 0, rejected: totals?.rejected ?? 0, eligible: totals?.eligible ?? 0 },
    orderCount: orderTotal?.n ?? 0,
    returnRate: pct(totals?.total ?? 0, orderTotal?.n ?? 0),
    series,
    monthly,
    reasons,
    products,
    decisions,
  };
}

export async function getInsights(storeId: string, range: { from: Date; to: Date }) {
  const inRange = and(eq(returnRequests.storeId, storeId), gte(returnRequests.requestedAt, range.from), lte(returnRequests.requestedAt, range.to));

  const sample = await db
    .select({
      requests: count(),
      minDate: sql<string | null>`min(${returnRequests.requestedAt})::text`,
      maxDate: sql<string | null>`max(${returnRequests.requestedAt})::text`,
    })
    .from(returnRequests)
    .where(inRange);

  // Units sold per product in the same window, so return rates are real ratios, not guesses.
  const soldResult = await db.execute<{ title: string; units: number }>(sql`
    select li->>'title' as title, sum((li->>'quantity')::int)::int as units
    from orders, jsonb_array_elements(orders.line_items) as li
    where orders.store_id = ${storeId}
      and orders.order_created_at >= ${range.from}
      and orders.order_created_at <= ${range.to}
    group by li->>'title'`);
  const sold = soldResult.rows;
  const soldMap = new Map(sold.map((s) => [s.title, s.units]));

  const perProduct = await db
    .select({
      title: returnItems.productTitle,
      returns: sql<number>`sum(${returnItems.quantity})::int`,
      sizeRelated: sql<number>`sum(case when ${returnItems.reasonCategory} = 'wrong_size' then ${returnItems.quantity} else 0 end)::int`,
      quality: sql<number>`sum(case when ${returnItems.reasonCategory} in ('quality_issue','damaged','not_as_described') then ${returnItems.quantity} else 0 end)::int`,
    })
    .from(returnItems)
    .innerJoin(returnRequests, eq(returnRequests.id, returnItems.returnRequestId))
    .where(and(eq(returnItems.storeId, storeId), gte(returnRequests.requestedAt, range.from), lte(returnRequests.requestedAt, range.to)))
    .groupBy(returnItems.productTitle)
    .orderBy(sql`1`);

  const totalRequests = sample[0]?.requests ?? 0;
  const sizeCount = await db.select({ n: count() }).from(returnRequests).where(and(inRange, eq(returnRequests.reasonCategory, "wrong_size")));
  const qualityCount = await db
    .select({ n: count() })
    .from(returnRequests)
    .where(and(inRange, sql`${returnRequests.reasonCategory} in ('quality_issue','damaged','not_as_described')`));

  const productInsights = perProduct
    .map((p) => {
      const units = soldMap.get(p.title) ?? null;
      return {
        title: p.title,
        returns: p.returns,
        units,
        returnRate: units ? pct(p.returns, units) : null,
        sizeShare: p.returns ? pct(p.sizeRelated, p.returns) : 0,
        qualityShare: p.returns ? pct(p.quality, p.returns) : 0,
        sizeRelated: p.sizeRelated,
        quality: p.quality,
      };
    })
    .sort((a, b) => b.returns - a.returns);

  // Recommendations are generated only from thresholds applied to real counts.
  const recommendations: Array<{ title: string; detail: string; severity: "high" | "medium" | "info" }> = [];
  for (const p of productInsights) {
    if (p.returns >= 3 && p.sizeShare >= 40) {
      recommendations.push({
        severity: "high",
        title: `${p.title} has a high share of size-related returns`,
        detail: `${p.sizeRelated} of ${p.returns} returns (${p.sizeShare}%) cite wrong size. Consider improving the size chart and adding clearer fit guidance.`,
      });
    }
    if (p.returns >= 3 && p.qualityShare >= 40) {
      recommendations.push({
        severity: "high",
        title: `${p.title} has repeated quality or condition complaints`,
        detail: `${p.quality} of ${p.returns} returns (${p.qualityShare}%) cite quality, damage, or not-as-described. Review packaging and listing accuracy.`,
      });
    }
    if (p.returnRate !== null && p.units && p.units >= 10 && p.returnRate >= 20) {
      recommendations.push({
        severity: "medium",
        title: `${p.title} return rate is ${p.returnRate}%`,
        detail: `${p.returns} returned units out of ${p.units} sold in this period. Compare against your category average.`,
      });
    }
  }
  if (totalRequests >= 5 && sizeCount[0]?.n && pct(sizeCount[0].n, totalRequests) >= 30 && !recommendations.some((r) => r.title.includes("size"))) {
    recommendations.push({
      severity: "info",
      title: "Size is a leading return reason across the store",
      detail: `${sizeCount[0].n} of ${totalRequests} requests cite wrong size. Check size guidance across your catalogue.`,
    });
  }

  const monthly = await db
    .select({
      month: sql<string>`to_char(${returnRequests.requestedAt} at time zone 'UTC', 'YYYY-MM')`,
      requests: count(),
      approved: sql<number>`count(*) filter (where ${returnRequests.status} in ('approved','pickup_pending','completed'))::int`,
      rejected: sql<number>`count(*) filter (where ${returnRequests.status} = 'rejected')::int`,
    })
    .from(returnRequests)
    .where(inRange)
    .groupBy(sql`1`)
    .orderBy(sql`1`);

  return {
    sample: { requests: totalRequests, from: sample[0]?.minDate ?? null, to: sample[0]?.maxDate ?? null, range: { from: dateOnly(range.from), to: dateOnly(range.to) } },
    sizeCount: sizeCount[0]?.n ?? 0,
    qualityCount: qualityCount[0]?.n ?? 0,
    productInsights,
    recommendations,
    monthly,
  };
}
