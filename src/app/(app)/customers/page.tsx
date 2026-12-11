import { Users } from "lucide-react";
import { and, count, desc, eq, ilike, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { customers, returnRequests } from "@/db/schema";
import { Card, EmptyState, PageHeader, Table, Td, Th } from "@/components/ui";
import { UrlFilters } from "@/components/client";
import { requireTenant } from "@/lib/tenancy";
import { maskPhone } from "@/lib/phone";
import { formatDate } from "@/lib/utils";

export const metadata = { title: "Customers" };

export default async function CustomersPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q } = await searchParams;
  const ctx = await requireTenant();
  const conds = [eq(customers.storeId, ctx.store.id)];
  if (q) {
    const like = `%${q.replace(/[%_]/g, "")}%`;
    conds.push(or(ilike(customers.email, like), ilike(customers.firstName, like), ilike(customers.lastName, like), ilike(customers.phone, like))!);
  }
  const rows = await db
    .select({
      id: customers.id,
      firstName: customers.firstName,
      lastName: customers.lastName,
      email: customers.email,
      phone: customers.phone,
      ordersCount: customers.ordersCount,
      createdAt: customers.createdAt,
      returns: sql<number>`(select count(*)::int from ${returnRequests} rr where rr.customer_id = ${customers.id} and rr.store_id = ${customers.storeId})`,
    })
    .from(customers)
    .where(and(...conds))
    .orderBy(desc(customers.ordersCount))
    .limit(200);
  const [{ total }] = await db.select({ total: count() }).from(customers).where(eq(customers.storeId, ctx.store.id));

  return (
    <>
      <PageHeader title="Customers" description={`${total} customers synced from Shopify. Phone numbers are masked.`} />
      <Card className="mb-5 p-4"><UrlFilters fields={[{ name: "q", label: "Search", type: "text" }]} /></Card>
      <Card className="overflow-hidden">
        {rows.length === 0 ? (
          <EmptyState icon={<Users className="h-5 w-5" />} title="No customers yet" description="Customers appear after your Shopify orders sync. Connect Shopify on the Shopify Settings page." />
        ) : (
          <Table>
            <thead><tr><Th>Customer</Th><Th>Email</Th><Th>WhatsApp</Th><Th>Orders</Th><Th>Return requests</Th><Th>Since</Th></tr></thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {rows.map((c) => (
                <tr key={c.id} className="hover:bg-slate-50/70">
                  <Td className="font-medium text-slate-900">{`${c.firstName ?? ""} ${c.lastName ?? ""}`.trim() || "Unnamed"}</Td>
                  <Td>{c.email ?? "—"}</Td>
                  <Td className="font-mono text-xs">{maskPhone(c.phone)}</Td>
                  <Td className="tabular-nums">{c.ordersCount}</Td>
                  <Td className="tabular-nums">{c.returns}</Td>
                  <Td className="text-slate-500">{formatDate(c.createdAt)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
