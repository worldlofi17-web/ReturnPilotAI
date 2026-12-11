import { Badge, Card, CardHeader, Field, Input, PageHeader } from "@/components/ui";
import { ActionForm } from "@/components/client";
import { changePasswordAction, updateProfileAction } from "@/app/actions/merchant";
import { requireTenant } from "@/lib/tenancy";
import { resendVerificationAction } from "@/app/actions/auth";
import { formatDate } from "@/lib/utils";

export const metadata = { title: "Profile Settings" };

export default async function ProfilePage() {
  const ctx = await requireTenant();
  return (
    <>
      <PageHeader title="Profile Settings" description="Your account and store details." />
      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="Account & store" description={`Member since ${formatDate(ctx.user.createdAt)}`} action={ctx.user.emailVerified ? <Badge tone="green">Email verified</Badge> : <Badge tone="amber">Unverified</Badge>} />
          <div className="p-5">
            <ActionForm action={updateProfileAction} submitLabel="Save changes">
              <div className="grid gap-4 md:grid-cols-2">
                <Field label="Full name" htmlFor="fullName"><Input id="fullName" name="fullName" required defaultValue={ctx.user.fullName} /></Field>
                <Field label="Email" htmlFor="email" hint="Contact support to change your login email."><Input id="email" value={ctx.user.email} disabled readOnly /></Field>
                <Field label="Store name" htmlFor="storeName"><Input id="storeName" name="storeName" required defaultValue={ctx.store.name} disabled={ctx.isDemo} /></Field>
                <Field label="Currency (ISO code)" htmlFor="currency"><Input id="currency" name="currency" maxLength={3} required defaultValue={ctx.store.currency} disabled={ctx.isDemo} /></Field>
              </div>
            </ActionForm>
          </div>
        </Card>

        <div className="space-y-6">
          <Card>
            <CardHeader title="Change password" />
            <div className="p-5">
              <ActionForm action={changePasswordAction} submitLabel="Update password">
                <Field label="Current password" htmlFor="currentPassword"><Input id="currentPassword" name="currentPassword" type="password" required autoComplete="current-password" /></Field>
                <Field label="New password" htmlFor="newPassword" hint="At least 8 characters."><Input id="newPassword" name="newPassword" type="password" required minLength={8} autoComplete="new-password" /></Field>
              </ActionForm>
            </div>
          </Card>
          {!ctx.user.emailVerified && (
            <Card className="p-5">
              <p className="text-sm text-slate-700">Your email is not verified yet.</p>
              <form action={resendVerificationAction} className="mt-3">
                <button className="text-sm font-medium text-indigo-700 hover:underline">Resend verification email</button>
              </form>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
