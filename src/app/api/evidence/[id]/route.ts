import { NextResponse, type NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { returnEvidence, stores } from "@/db/schema";
import { getSessionUser } from "@/lib/auth/session";
import { readEvidenceFile, verifyEvidenceSignature } from "@/lib/infra";

export const dynamic = "force-dynamic";

/**
 * Serves private return evidence. Access requires a non-expired HMAC signature
 * and an authenticated owner of the workspace that holds the evidence.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const exp = req.nextUrl.searchParams.get("exp") ?? "";
  const sig = req.nextUrl.searchParams.get("sig") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(id) || !verifyEvidenceSignature(id, exp, sig)) {
    return new NextResponse("Not found", { status: 404 });
  }

  const user = await getSessionUser();
  if (!user) return new NextResponse("Not found", { status: 404 });

  const [row] = await db.select({ storagePath: returnEvidence.storagePath, mimeType: returnEvidence.mimeType, content: returnEvidence.content })
    .from(returnEvidence)
    .innerJoin(stores, eq(stores.id, returnEvidence.storeId))
    .where(and(eq(returnEvidence.id, id), eq(stores.ownerId, user.id)))
    .limit(1);
  if (!row) return new NextResponse("Not found", { status: 404 });

  const data = row.content ?? await readEvidenceFile(row.storagePath).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  });
  if (!data) return new NextResponse("Not found", { status: 404 });
  return new NextResponse(new Uint8Array(data), {
    status: 200,
    headers: {
      "Content-Type": row.mimeType,
      "Content-Length": String(data.length),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline",
    },
  });
}
