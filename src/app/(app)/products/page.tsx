import Image from "next/image";
import { Package } from "lucide-react";
import { and, eq, ilike, sql } from "drizzle-orm";
import { db } from "@/db";
import { products } from "@/db/schema";
import { Badge, Card, EmptyState, PageHeader, Table, Td, Th } from "@/components/ui";
import { UrlFilters } from "@/components/client";
import { requireTenant } from "@/lib/tenancy";
import { formatMoney } from "@/lib/utils";

export const metadata = { title: "Products" };

export default async function ProductsPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q } = await searchParams;
  const ctx = await requireTenant();
  const conds = [eq(products.storeId, ctx.store.id)];
  if (q) conds.push(ilike(products.title, `%${q.replace(/[%_]/g, "")}%`));
  const rows = await db
    .select({
      id: products.id,
      title: products.title,
      productType: products.productType,
      tags: products.tags,
      status: products.status,
      imageUrl: products.imageUrl,
      variants: products.variants,
      price: sql<string | null>`(${products.variants}->0->>'price')`,
      returns: sql<number>`(select coalesce(sum(ri.quantity), 0)::int from return_items ri where ri.product_id = ${products.id})`,
    })
    .from(products)
    .where(and(...conds))
    .orderBy(products.title)
    .limit(300);

  return (
    <>
      <PageHeader title="Products" description="Synced from Shopify. Return counts come from your return requests." />
      <Card className="mb-5 p-4"><UrlFilters fields={[{ name: "q", label: "Search", type: "text" }]} /></Card>
      <Card className="overflow-hidden">
        {rows.length === 0 ? (
          <EmptyState icon={<Package className="h-5 w-5" />} title="No products synced" description="Run a Shopify sync from the Shopify Settings page to import your catalogue." />
        ) : (
          <Table>
            <thead><tr><Th>Product</Th><Th>Category</Th><Th>Tags</Th><Th>Variants</Th><Th>Price</Th><Th>Returned units</Th><Th>Status</Th></tr></thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {rows.map((p) => (
                <tr key={p.id} className="hover:bg-slate-50/70">
                  <Td>
                    <div className="flex items-center gap-3">
                      {p.imageUrl ? (
                        <Image src={p.imageUrl} alt="" width={36} height={36} unoptimized className="h-9 w-9 rounded-md border border-slate-200 object-cover" />
                      ) : (
                        <span className="grid h-9 w-9 place-items-center rounded-md bg-slate-100 text-slate-400"><Package className="h-4 w-4" /></span>
                      )}
                      <span className="font-medium text-slate-900">{p.title}</span>
                    </div>
                  </Td>
                  <Td>{p.productType || "—"}</Td>
                  <Td>
                    <div className="flex flex-wrap gap-1">{p.tags.slice(0, 3).map((t) => <Badge key={t}>{t}</Badge>)}</div>
                  </Td>
                  <Td className="tabular-nums">{p.variants.length}</Td>
                  <Td className="tabular-nums">{formatMoney(p.price, ctx.store.currency)}</Td>
                  <Td className="tabular-nums">{p.returns}</Td>
                  <Td><Badge tone={p.status === "ACTIVE" ? "green" : "neutral"}>{p.status.toLowerCase()}</Badge></Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
