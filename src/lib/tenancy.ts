import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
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
export async function getTenantContext(): Promise<TenantContext | null> {
  const user = await getSessionUser();
  if (!user) return null;

  const owned = await db.select().from(stores).where(eq(stores.ownerId, user.id)).orderBy(asc(stores.createdAt));
  if (owned.length === 0) return null;

  const requested = (await cookies()).get(STORE_COOKIE)?.value;
  const store = owned.find((s) => s.id === requested) ?? owned.find((s) => !s.isDemo) ?? owned[0];
  return { user, store, isDemo: store.isDemo };
}

export async function requireTenant(): Promise<TenantContext> {
  const ctx = await getTenantContext();
  if (!ctx) {
    await requireUser();
    redirect("/login");
  }
  return ctx;
}

export async function listOwnedStores(userId: string) {
  return db.select().from(stores).where(eq(stores.ownerId, userId)).orderBy(asc(stores.createdAt));
}

/** Integration status for the signed-in tenant. Never returns secrets. */
export async function getIntegrationStatus(storeId: string) {
  const [shopify] = await db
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
    .limit(1);
  const [wa] = await db
    .select({
      status: whatsappConnections.status,
      phoneNumberId: whatsappConnections.phoneNumberId,
      businessAccountId: whatsappConnections.businessAccountId,
      displayPhoneNumber: whatsappConnections.displayPhoneNumber,
      lastError: whatsappConnections.lastError,
      lastVerifiedAt: whatsappConnections.lastVerifiedAt,
    })
    .from(whatsappConnections)
    .where(and(eq(whatsappConnections.storeId, storeId)))
    .limit(1);
  return { shopify: shopify ?? null, whatsapp: wa ?? null };
}
