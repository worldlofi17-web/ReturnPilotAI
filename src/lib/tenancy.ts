import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { shopifyConnections, stores, whatsappConnections } from "@/db/schema";
import { getSessionUser, requireUser, STORE_COOKIE, type SessionUser } from "@/lib/auth/session";

export type TenantContext = {
  user: SessionUser;
  store: typeof stores.$inferSelect;
  isDemo: boolean;
};

/**
 * Resolves the active store for the signed-in merchant. The store must be owned
 * by the user – a forged cookie pointing to another merchant's store is ignored.
 */
export const getTenantContext = cache(async (): Promise<TenantContext | null> => {
  const user = await getSessionUser();
  if (!user) return null;

  const [owned, jar] = await Promise.all([listOwnedStores(user.id), cookies()]);
  if (owned.length === 0) return null;

  const requested = jar.get(STORE_COOKIE)?.value;
  const store = owned.find((s) => s.id === requested) ?? owned.find((s) => !s.isDemo) ?? owned[0];
  return { user, store, isDemo: store.isDemo };
});

export async function requireTenant(): Promise<TenantContext> {
  const ctx = await getTenantContext();
  if (!ctx) {
    await requireUser();
    redirect("/login");
  }
  return ctx;
}

export const listOwnedStores = cache(async (userId: string) => {
  return db.select().from(stores).where(eq(stores.ownerId, userId)).orderBy(asc(stores.createdAt));
});

/** Integration status for the signed-in tenant. Never returns secrets. */
export async function getIntegrationStatus(storeId: string) {
  const [[shopify], [wa]] = await Promise.all([
    db
      .select({
        status: shopifyConnections.status,
        shopDomain: shopifyConnections.shopDomain,
        shopName: shopifyConnections.shopName,
        lastSyncedAt: shopifyConnections.lastSyncedAt,
        lastError: shopifyConnections.lastError,
        scopes: shopifyConnections.scopes,
        webhooksRegisteredAt: shopifyConnections.webhooksRegisteredAt,
    })
      .from(shopifyConnections)
      .where(eq(shopifyConnections.storeId, storeId))
      .limit(1),
    db
      .select({
        status: whatsappConnections.status,
        phoneNumberId: whatsappConnections.phoneNumberId,
        businessAccountId: whatsappConnections.businessAccountId,
        displayPhoneNumber: whatsappConnections.displayPhoneNumber,
        lastError: whatsappConnections.lastError,
        lastVerifiedAt: whatsappConnections.lastVerifiedAt,
    })
      .from(whatsappConnections)
      .where(eq(whatsappConnections.storeId, storeId))
      .limit(1),
  ]);
  return { shopify: shopify ?? null, whatsapp: wa ?? null };
}
