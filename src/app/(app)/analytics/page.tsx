import { BarChart3 } from "lucide-react";
import { Card, CardHeader, EmptyState, PageHeader, Stat, Badge } from "@/components/ui";
import { HorizontalBars, RangeSelect, ReasonDonut, RequestsAreaChart, StackedMonthly } from "@/components/client";
import { getDashboardData, resolveRange } from "@/lib/insights";
import { requireTenant } from "@/lib/tenancy";
import { REASON_LABELS } from "@/lib/utils";
import { db } from "@/db";
import { returnAnalytics } from "@/db/schema";
import { and, eq, gte, lte, desc } from "drizzle-orm";

export const metadata = { title: "Analytics" };

export default async function AnalyticsPage({ searchParams }: { searchParams: Promise<{ range?: string; from?: string; to?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTenant();
  const range = resolveRange(sp);
  const data = await getDashboardData(ctx.store.id, range);
  // Daily snapshots (return_analytics) are refreshed on each decision; used for the trend card.
  const snapshots = await db
    .select()
    .from(returnAnalytics)
    .where(and(eq(returnAnalytics.storeId, ctx.store.id), gte(returnAnalytics.day, range.from.toISOString().slice(0, 10)), lte(returnAnalytics.day, range.to.toISOString().slice(0, 10))))
    .orderBy(desc(returnAnalytics.day))
    .limit(120);
  const pendingNow = data.totals.pending;
  const monthlyStacked = data.monthly.map((m) => ({ month: m.month, requests: m.n, approved: 0, rejected: 0 }));
  void monthlyStacked;
  const decisionSplit = [
    { name: "Approved", value: data.decisions.approved },
    { name: "Rejected", value: data.decisions.rejected },
    { name: "Pending", value: data.decisions.pending },
  ].filter((d) => d.value > 0);

  const empty = data.totals.total === 0;

  return (
    <>
      <PageHeader title="Analytics" description={`${range.label} · all figures come directly from your return records.`} actions={<RangeSelect value={range.key} />} />
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        <Stat label="Return requests" value={data.totals.total} hint={range.label} />
        <Stat label="Return rate" value={`${data.returnRate}%`} hint={`${data.orderCount} orders in range`} />
        <Stat label="Pending requests" value={pendingNow} hint="Awaiting a decision" />
        <Stat label="Approval rate" value={data.totals.approved + data.totals.rejected ? `${Math.round((data.totals.approved / (data.totals.approved + data.totals.rejected)) * 100)}%` : "—"} hint="Approved ÷ decided" />
      </div>

      {empty ? (
        <Card className="mt-6">
          <EmptyState icon={<BarChart3 className="h-5 w-5" />} title="No return data for this period" description="Charts populate once return requests are created. Choose a longer range or wait for your first WhatsApp return." />
        </Card>
      ) : (
        <div className="mt-6 grid gap-6 xl:grid-cols-2">
          <Card className="xl:col-span-2">
            <CardHeader title="Return requests over time" description="Daily count of new requests" />
            <div className="p-5"><RequestsAreaChart data={data.series} /></div>
          </Card>
          <Card>
            <CardHeader title="Return reasons" description="Share of requests by reason" />
            <div className="p-5"><ReasonDonut data={data.reasons.map((r) => ({ name: REASON_LABELS[r.reason] ?? "Unspecified", value: r.n }))} /></div>
          </Card>
          <Card>
            <CardHeader title="Approval vs rejection" description="Decided requests in range" />
            <div className="p-5">
              {decisionSplit.length ? <ReasonDonut data={decisionSplit} /> : <EmptyState title="No decisions yet" description="Approve or reject requests to see this split." />}
            </div>
          </Card>
          <Card>
            <CardHeader title="Product-wise returns" description="Units returned, top products" />
            <div className="p-5">
              {data.products.length ? <HorizontalBars data={data.products.map((p) => ({ name: p.title ?? "Unknown", value: p.n }))} /> : <EmptyState title="No product returns" description="Product breakdown appears once requests include line items." />}
            </div>
          </Card>
          <Card>
            <CardHeader title="Monthly trend" description="Requests per calendar month (all time)" />
            <div className="p-5">
              {data.monthly.length ? <StackedMonthly data={data.monthly.map((m) => ({ month: m.month, requests: m.n, approved: 0, rejected: 0 }))} /> : <EmptyState title="No monthly data" description="Monthly trends need at least one request." />}
            </div>
          </Card>
          <Card className="xl:col-span-2">
            <CardHeader title="Daily analytics snapshots" description="Stored daily rollups (return_analytics table)" action={<Badge>{snapshots.length} days</Badge>} />
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead className="bg-slate-50/70 text-left text-xs uppercase tracking-wide text-slate-500">
                  <tr><th className="px-4 py-2">Day</th><th className="px-4 py-2">Requests</th><th className="px-4 py-2">Eligible</th><th className="px-4 py-2">Manual review</th><th className="px-4 py-2">Approved</th><th className="px-4 py-2">Rejected</th><th className="px-4 py-2">Pending</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {snapshots.length === 0 && <tr><td colSpan={7} className="px-4 py-6 text-center text-slate-500">No snapshots in this range yet.</td></tr>}
                  {snapshots.map((s) => (
                    <tr key={s.id}><td className="px-4 py-2.5">{s.day}</td><td className="px-4 py-2.5 tabular-nums">{s.totalRequests}</td><td className="px-4 py-2.5 tabular-nums">{s.eligibleCount}</td><td className="px-4 py-2.5 tabular-nums">{s.manualReviewCount}</td><td className="px-4 py-2.5 tabular-nums">{s.approvedCount}</td><td className="px-4 py-2.5 tabular-nums">{s.rejectedCount}</td><td className="px-4 py-2.5 tabular-nums">{s.pendingCount}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}
    </>
  );
}
