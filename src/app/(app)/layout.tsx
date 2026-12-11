import { and, count, eq, isNull } from "drizzle-orm";
import type { ReactNode } from "react";
import { db } from "@/db";
import { notifications } from "@/db/schema";
import { AppShell } from "@/components/client";
import { listOwnedStores, requireTenant } from "@/lib/tenancy";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const ctx = await requireTenant();
  const stores = await listOwnedStores(ctx.user.id);
  const [{ n }] = await db
    .select({ n: count() })
    .from(notifications)
    .where(and(eq(notifications.storeId, ctx.store.id), isNull(notifications.readAt)));

  return (
    <AppShell
      user={{ name: ctx.user.fullName, email: ctx.user.email, verified: ctx.user.emailVerified }}
      stores={stores.map((s) => ({ id: s.id, name: s.name, isDemo: s.isDemo }))}
      activeStoreId={ctx.store.id}
      isDemo={ctx.isDemo}
      unread={n}
    >
      {children}
    </AppShell>
  );
}
