import Link from "next/link";
import { desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { conversations, whatsappConnections } from "@/db/schema";
import { Badge, Card, CardHeader, EmptyState, Field, Input, Notice, PageHeader, Table, Td, Th } from "@/components/ui";
import { ActionForm, CopyField, GuideList } from "@/components/client";
import { saveWhatsAppAction, sendWhatsAppTestAction } from "@/app/actions/merchant";
import { requireTenant } from "@/lib/tenancy";
import { appUrl, config } from "@/lib/env";
import { formatDateTime } from "@/lib/utils";
import { maskPhone } from "@/lib/phone";

export const metadata = { title: "WhatsApp Settings" };

export default async function WhatsAppSettingsPage() {
  const ctx = await requireTenant();
  const [conn] = await db.select({
    id: whatsappConnections.id,
    phoneNumberId: whatsappConnections.phoneNumberId,
    businessAccountId: whatsappConnections.businessAccountId,
    displayPhoneNumber: whatsappConnections.displayPhoneNumber,
    status: whatsappConnections.status,
    lastVerifiedAt: whatsappConnections.lastVerifiedAt,
    lastError: whatsappConnections.lastError,
    hasWebhookAuth: sql<boolean>`${whatsappConnections.webhookAuth} is not null`,
  }).from(whatsappConnections).where(eq(whatsappConnections.storeId, ctx.store.id)).limit(1);
  const recent = await db
    .select()
    .from(conversations)
    .where(eq(conversations.storeId, ctx.store.id))
    .orderBy(desc(conversations.updatedAt))
    .limit(10);
  const sharedWebhook = Boolean(config.whatsapp.verifyToken && config.whatsapp.appSecret);
  const callbackUrl = new URL("/api/webhooks/whatsapp", appUrl());
  if (conn?.hasWebhookAuth) callbackUrl.searchParams.set("connection", conn.id);

  return (
    <>
      <PageHeader title="WhatsApp Settings" description="Official Meta WhatsApp Business Cloud API. Tokens are encrypted on the server." />

      {ctx.isDemo && <div className="mb-5"><Notice tone="warn">Demo workspace. Connect WhatsApp from a live workspace.</Notice></div>}

      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader
            title="Credentials"
            description="Use a permanent system-user token with whatsapp_business_messaging and whatsapp_business_management permissions."
            action={conn ? <Badge tone={conn.status === "connected" ? "green" : "red"}>{conn.status === "connected" ? "Connected" : "Error"}</Badge> : <Badge>Not connected</Badge>}
          />
          <div className="space-y-5 p-5">
            {conn && (
              <dl className="grid gap-4 text-sm sm:grid-cols-3">
                <div><dt className="text-xs text-slate-500">Display number</dt><dd className="mt-0.5 font-medium">{conn.displayPhoneNumber ?? "—"}</dd></div>
                <div><dt className="text-xs text-slate-500">Phone Number ID</dt><dd className="mt-0.5 font-mono text-xs">{conn.phoneNumberId}</dd></div>
                <div><dt className="text-xs text-slate-500">Last verified</dt><dd className="mt-0.5">{formatDateTime(conn.lastVerifiedAt)}</dd></div>
                {conn.lastError && <div className="sm:col-span-3"><Notice tone="error">Last error: {conn.lastError}</Notice></div>}
              </dl>
            )}
            {!ctx.isDemo && <ActionForm action={saveWhatsAppAction} submitLabel={conn ? "Verify & update" : "Verify & connect"} pendingLabel="Verifying with Meta…">
              <div className="grid gap-4 md:grid-cols-2">
                <Field label="Phone Number ID" htmlFor="phoneNumberId"><Input id="phoneNumberId" name="phoneNumberId" required inputMode="numeric" defaultValue={conn?.phoneNumberId ?? ""} /></Field>
                <Field label="WhatsApp Business Account ID" htmlFor="businessAccountId"><Input id="businessAccountId" name="businessAccountId" required inputMode="numeric" defaultValue={conn?.businessAccountId ?? ""} /></Field>
              </div>
              <Field label="Access token" htmlFor="accessToken" hint={conn ? "Re-enter to rotate. Stored encrypted; never displayed again." : "Stored encrypted with AES-256-GCM."}>
                <Input id="accessToken" name="accessToken" type="password" autoComplete="off" required={!conn} placeholder={conn ? "••••••••••••" : "EAAG…"} />
              </Field>
              <Field label="Meta App Secret" htmlFor="appSecret" hint={conn?.hasWebhookAuth ? "Leave blank to keep the saved secret." : "Find this in your Meta App Settings under Basic."}>
                <Input id="appSecret" name="appSecret" type="password" autoComplete="new-password" maxLength={512} required={!conn?.hasWebhookAuth && !sharedWebhook} />
              </Field>
              <Field label="Webhook Verify Token" htmlFor="verifyToken" hint={conn?.hasWebhookAuth ? "Leave blank to keep the saved token. Enter a new token here and in Meta to rotate it." : "Choose a token and enter the same value in Meta."}>
                <Input id="verifyToken" name="verifyToken" type="password" autoComplete="new-password" maxLength={256} required={!conn?.hasWebhookAuth && !sharedWebhook} />
              </Field>
            </ActionForm>}
          </div>
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader title="Webhook" description="Set this in Meta App → WhatsApp → Configuration" />
            <div className="space-y-4 p-5">
              {conn && (conn.hasWebhookAuth || sharedWebhook) ? (
                <>
                  <CopyField value={callbackUrl.toString()} label="callback URL" />
                  <p className="text-xs text-slate-600">Paste this URL in Meta, enter the same Verify Token, and subscribe to the <code>messages</code> field.</p>
                </>
              ) : <p className="text-xs text-slate-600">Save your credentials to get your callback URL.</p>}
              <p className="text-xs text-slate-500">Meta needs a public HTTPS callback URL for verification and delivery.</p>
            </div>
          </Card>
          <Card>
            <CardHeader title="Test message" description="Sends the approved hello_world template" />
            <div className="p-5">
              <ActionForm action={sendWhatsAppTestAction} submitLabel="Send test" pendingLabel="Sending…">
                <Field label="Recipient (international format)" htmlFor="to" hint="Digits only, e.g. 919876543210. The number must be a test recipient or opted in.">
                  <Input id="to" name="to" inputMode="numeric" required disabled={!conn} />
                </Field>
              </ActionForm>
            </div>
          </Card>
          <Card>
            <CardHeader title="Compliance" />
            <div className="p-5"><GuideList items={[
              "Only message customers who opted in to WhatsApp communication.",
              "Free-form replies are sent only within 24 hours of the customer's last message.",
              "Outside that window, notifications use a Meta-approved template (WHATSAPP_UPDATE_TEMPLATE).",
            ]} /></div>
          </Card>
        </div>
      </div>

      <Card className="mt-6 overflow-hidden">
        <CardHeader title="Recent conversations" description="Open a return request to see its full thread" />
        {recent.length === 0 ? (
          <EmptyState title="No conversations yet" description="Inbound WhatsApp messages from customers appear here once the webhook is verified." />
        ) : (
          <Table>
            <thead><tr><Th>Customer</Th><Th>State</Th><Th>Language</Th><Th>Attention</Th><Th>Last activity</Th></tr></thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {recent.map((c) => (
                <tr key={c.id}>
                  <Td><span className="font-medium text-slate-900">{c.customerName ?? "Customer"}</span> <span className="ml-1 font-mono text-xs text-slate-500">{maskPhone(c.customerPhone)}</span></Td>
                  <Td><Badge>{c.state.replace(/_/g, " ")}</Badge></Td>
                  <Td>{c.language}</Td>
                  <Td>{c.needsAttention ? <Badge tone="red">Needs you</Badge> : <span className="text-slate-400">—</span>}</Td>
                  <Td className="text-slate-500">{formatDateTime(c.lastMessageAt ?? c.updatedAt)} <Link href="/returns" className="ml-2 text-indigo-700 hover:underline">Returns</Link></Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </>
  );
}
