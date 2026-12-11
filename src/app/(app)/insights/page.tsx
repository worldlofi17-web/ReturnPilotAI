import { AlertTriangle, Info, Lightbulb, Sparkles } from "lucide-react";
import { Badge, Card, CardHeader, EmptyState, PageHeader, Stat, Table, Td, Th } from "@/components/ui";
import { RangeSelect, TrendLine } from "@/components/client";
import { getInsights, resolveRange } from "@/lib/insights";
import { requireTenant } from "@/lib/tenancy";
import { formatDate } from "@/lib/utils";

export const metadata = { title: "AI Insights" };

export default async function InsightsPage({ searchParams }: { searchParams: Promise<{ range?: string; from?: string; to?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTenant();
  const range = resolveRange(sp);
  const ins = await getInsights(ctx.store.id, range);
  const hasSample = ins.sample.requests > 0;

  return (
    <>
      <PageHeader
        title="AI Insights"
        description="Patterns in your real return data. Recommendations appear only when counts cross clear thresholds."
        actions={<RangeSelect value={range.key} />}
      />

      <Card className="mb-6 flex flex-wrap items-center gap-x-6 gap-y-2 px-5 py-4 text-sm">
        <span className="flex items-center gap-2 text-slate-600"><Info className="h-4 w-4 text-slate-400" />Sample size</span>
        <span className="font-semibold tabular-nums">{ins.sample.requests} return requests</span>
        <span className="text-slate-500">Date range: {ins.sample.range.from} → {ins.sample.range.to}</span>
        {ins.sample.from && <span className="text-slate-500">Earliest record: {formatDate(ins.sample.from)}</span>}
      </Card>

      {!hasSample ? (
        <Card>
          <EmptyState icon={<Sparkles className="h-5 w-5" />} title="Not enough return data yet" description="Insights are generated from return requests in your database. Once requests arrive, size, quality and product patterns appear here." />
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
            <Stat label="Size-related" value={ins.sizeCount} hint={`${ins.sample.requests ? Math.round((ins.sizeCount / ins.sample.requests) * 100) : 0}% of requests`} />
            <Stat label="Quality / condition" value={ins.qualityCount} hint="Quality, damage or not-as-described" />
            <Stat label="Products with returns" value={ins.productInsights.length} hint="In this period" />
            <Stat label="Recommendations" value={ins.recommendations.length} hint="Based on thresholds" />
          </div>

          <div className="mt-6 grid gap-6 xl:grid-cols-3">
            <Card className="xl:col-span-2">
              <CardHeader title="Recommendations" description="Each item cites the counts it is based on" />
              <ul className="divide-y divide-slate-100">
                {ins.recommendations.length === 0 && <li className="px-5 py-6 text-sm text-slate-500">No thresholds crossed in this period. Keep collecting data for stronger signals.</li>}
                {ins.recommendations.map((r, i) => (
                  <li key={i} className="flex gap-4 px-5 py-4">
                    <span className={`mt-0.5 grid h-8 w-8 flex-none place-items-center rounded-lg ${r.severity === "high" ? "bg-rose-50 text-rose-600" : r.severity === "medium" ? "bg-amber-50 text-amber-700" : "bg-sky-50 text-sky-700"}`}>
                      {r.severity === "high" ? <AlertTriangle className="h-4 w-4" /> : <Lightbulb className="h-4 w-4" />}
                    </span>
                    <div>
                      <p className="text-sm font-medium text-slate-900">{r.title}</p>
                      <p className="mt-1 text-sm text-slate-600">{r.detail}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </Card>
            <Card>
              <CardHeader title="Monthly trend" description="Requests per month in range" />
              <div className="p-5">
                {ins.monthly.length ? <TrendLine data={ins.monthly.map((m) => ({ month: m.month, requests: m.requests }))} /> : <EmptyState title="No trend yet" description="Needs requests in range." />}
              </div>
            </Card>
          </div>

          <Card className="mt-6 overflow-hidden">
            <CardHeader title="Product patterns" description="Return counts, size and quality shares, and return rate where units sold are known" />
            {ins.productInsights.length === 0 ? (
              <EmptyState title="No product-level data" description="Product patterns appear when return requests include line items." />
            ) : (
              <Table>
                <thead><tr><Th>Product</Th><Th className="text-right">Returns</Th><Th className="text-right">Units sold</Th><Th className="text-right">Return rate</Th><Th>Size share</Th><Th>Quality share</Th></tr></thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {ins.productInsights.map((p) => (
                    <tr key={p.title} className="hover:bg-slate-50/70">
                      <Td className="font-medium text-slate-900">{p.title}</Td>
                      <Td className="text-right tabular-nums">{p.returns}</Td>
                      <Td className="text-right tabular-nums">{p.units ?? "—"}</Td>
                      <Td className="text-right tabular-nums">{p.returnRate === null ? "—" : `${p.returnRate}%`}</Td>
                      <Td>{p.sizeShare >= 40 ? <Badge tone="red">{p.sizeShare}%</Badge> : <span className="tabular-nums">{p.sizeShare}%</span>}</Td>
                      <Td>{p.qualityShare >= 40 ? <Badge tone="red">{p.qualityShare}%</Badge> : <span className="tabular-nums">{p.qualityShare}%</span>}</Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>
        </>
      )}
    </>
  );
}
