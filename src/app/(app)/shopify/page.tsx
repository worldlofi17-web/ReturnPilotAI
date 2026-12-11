import { CheckCircle2, AlertTriangle, Store } from "lucide-react";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { shopifyConnections } from "@/db/schema";
import { Badge, Card, CardHeader, Notice, PageHeader, Field, Input, Button } from "@/components/ui";
import { ActionForm, CopyField, GuideList } from "@/components/client";
import { connectShopifyAction, disconnectShopifyAction, syncShopifyAction } from "@/app/actions/merchant";
import { requireTenant } from "@/lib/tenancy";
import { config, appUrl } from "@/lib/env";
import { formatDateTime } from "@/lib/utils";
import { countStoreRecords } from "@/lib/shopify/sync";
import { WEBHOOK_TOPICS } from "@/lib/shopify/webhooks";

export const metadata = { title: "Shopify Settings" };

export default async function ShopifySettingsPage({ searchParams }: { searchParams: Promise<{ status?: string; message?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTenant();
  const [conn] = await db.select({
    shopDomain: shopifyConnections.shopDomain,
    status: shopifyConnections.status,
    shopName: shopifyConnections.shopName,
    lastSyncedAt: shopifyConnections.lastSyncedAt,
    webhooksRegisteredAt: shopifyConnections.webhooksRegisteredAt,
    scopes: shopifyConnections.scopes,
    lastError: shopifyConnections.lastError,
  }).from(shopifyConnections).where(eq(shopifyConnections.storeId, ctx.store.id)).limit(1);
  const counts = conn ? await countStoreRecords(ctx.store.id) : null;
  const connected = conn?.status === "connected";
  const appConfigured = Boolean(config.shopify.clientId && config.shopify.clientSecret);

  return (
    <>
      <PageHeader title="Shopify Settings" description="Connect your store with OAuth. ReturnPilot never asks for your Shopify password." />

      {sp.status === "connected" && <div className="mb-5"><Notice tone="success">Shopify connected. Use Sync products &amp; orders to import your store data.</Notice></div>}
      {sp.status === "error" && <div className="mb-5"><Notice tone="error">Connection failed: {sp.message ?? "unknown error"}</Notice></div>}
      {ctx.isDemo && <div className="mb-5"><Notice tone="warn">Demo workspace. Connect a real store from a live workspace.</Notice></div>}

      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="Connection" description="OAuth 2.0 with state verification and HMAC-checked callbacks" action={
            connected ? <Badge tone="green"><CheckCircle2 className="h-3 w-3" />Connected</Badge>
              : conn ? <Badge tone="red"><AlertTriangle className="h-3 w-3" />{conn.status}</Badge>
              : <Badge>Not connected</Badge>
          } />
          <div className="space-y-6 p-5">
            {connected || conn ? (
              <dl className="grid gap-4 text-sm sm:grid-cols-2">
                <div><dt className="text-xs text-slate-500">Shop domain</dt><dd className="mt-0.5 font-medium">{conn?.shopDomain}</dd></div>
                <div><dt className="text-xs text-slate-500">Store name</dt><dd className="mt-0.5 font-medium">{conn?.shopName ?? "—"}</dd></div>
                <div><dt className="text-xs text-slate-500">Last sync</dt><dd className="mt-0.5">{formatDateTime(conn?.lastSyncedAt)}</dd></div>
                <div><dt className="text-xs text-slate-500">Webhooks</dt><dd className="mt-0.5">{conn?.webhooksRegisteredAt ? `Registered ${formatDateTime(conn.webhooksRegisteredAt)}` : "Not registered"}</dd></div>
                <div className="sm:col-span-2"><dt className="text-xs text-slate-500">Granted scopes</dt><dd className="mt-0.5 font-mono text-xs text-slate-700">{conn?.scopes || config.shopify.scopes}</dd></div>
                {conn?.lastError && <div className="sm:col-span-2"><Notice tone="error">Last error: {conn.lastError}</Notice></div>}
              </dl>
            ) : null}

            {counts && (
              <div className="grid grid-cols-3 gap-3">
                {[["Orders", counts.orders], ["Products", counts.products], ["Customers", counts.customers]].map(([l, v]) => (
                  <div key={l} className="rounded-lg bg-slate-50 p-4"><p className="text-xs text-slate-500">{l}</p><p className="mt-1 text-xl font-semibold tabular-nums">{v}</p></div>
                ))}
              </div>
            )}

            {!connected && !ctx.isDemo && (
              <ActionForm action={connectShopifyAction} submitLabel="Connect Shopify">
                <Field label="Shop domain" htmlFor="shop">
                  <Input id="shop" name="shop" placeholder="your-store.myshopify.com" defaultValue={conn?.shopDomain} required />
                </Field>
                <Field label="Shopify client ID" htmlFor="clientId">
                  <Input id="clientId" name="clientId" autoComplete="off" maxLength={255} required={!appConfigured} />
                </Field>
                <Field label="Shopify client secret" htmlFor="clientSecret">
                  <Input id="clientSecret" name="clientSecret" type="password" autoComplete="new-password" maxLength={512} required={!appConfigured} />
                </Field>
                {appConfigured && <p className="text-xs text-slate-500">Leave both credential fields blank to use the ReturnPilot Shopify app.</p>}
              </ActionForm>
            )}

            {connected && (
              <div className="flex flex-wrap gap-3">
                <ActionForm action={syncShopifyAction} submitLabel="Sync now" pendingLabel="Syncing…" hideSubmit>
                  <Button type="submit" variant="outline">Sync products & orders</Button>
                </ActionForm>
                <ActionForm action={disconnectShopifyAction} submitLabel="Disconnect" hideSubmit>
                  <Button type="submit" variant="danger">Disconnect and delete token</Button>
                </ActionForm>
              </div>
            )}
          </div>
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader title="Webhook endpoint" description="Configured automatically on connect" />
            <div className="space-y-4 p-5">
              <CopyField value={`${appUrl()}/api/webhooks/shopify`} label="webhook URL" />
              <ul className="space-y-1 text-xs text-slate-500">{WEBHOOK_TOPICS.map((t) => <li key={t} className="font-mono">{t.toLowerCase().replace(/_/g, "/")}</li>)}</ul>
              <p className="text-xs text-slate-500">Shopify needs a public HTTPS URL to deliver webhooks.</p>
            </div>
          </Card>
          <Card>
            <CardHeader title="Setup guide" />
            <div className="p-5">
              <GuideList items={[
                "Create an app in the Shopify Dev Dashboard and add the OAuth redirect URL below to its allowed redirect URLs.",
                "Enter the app credentials and your .myshopify.com domain above, then approve access in Shopify.",
                "Run a sync. Historical orders beyond 60 days need the read_all_orders scope, which requires Shopify approval.",
              ]} />
              <div className="mt-4"><CopyField value={config.shopify.redirectUri} label="OAuth redirect URL" /></div>
            </div>
          </Card>
          <Card className="p-5 text-xs text-slate-500">
            <Store className="mb-2 h-4 w-4 text-slate-400" />
            Customer names, emails and phone numbers are protected customer data. Shopify requires app approval for protected customer data before production use.
          </Card>
        </div>
      </div>
    </>
  );
}
