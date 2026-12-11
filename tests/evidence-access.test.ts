import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/evidence/[id]/route";

const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  query: vi.fn(),
  read: vi.fn(),
  verify: vi.fn(),
}));

vi.mock("@/db", () => ({
  db: { select: () => ({ from: () => ({ innerJoin: () => ({ where: mocks.query }) }) }) },
}));
vi.mock("@/lib/auth/session", () => ({ getSessionUser: mocks.user }));
vi.mock("@/lib/infra", () => ({ readEvidenceFile: mocks.read, verifyEvidenceSignature: mocks.verify }));

const evidenceId = "26f28df4-afed-4c06-839b-d2ae2b503d53";
const ownerId = "3588c4f5-1a7b-459d-83d3-6482d6c40eb8";
const otherId = "545b9259-bba7-4e23-85da-4a35e9fd1582";
const request = () => GET(new NextRequest(`http://localhost/api/evidence/${evidenceId}?exp=123&sig=test`), {
  params: Promise.resolve({ id: evidenceId }),
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.verify.mockReturnValue(true);
  mocks.read.mockResolvedValue(Buffer.from("test image"));
  mocks.query.mockImplementation((condition: SQL) => {
    const where = new PgDialect().sqlToQuery(condition);
    expect(where.sql).toContain('"stores"."owner_id"');
    expect(where.params).toContain(evidenceId);
    return {
      limit: async () => where.params.includes(ownerId) ? [{ storagePath: "fixture.png", mimeType: "image/png" }] : [],
    };
  });
});

describe("return evidence access", () => {
  it("rejects a signed link when the account is anonymous", async () => {
    mocks.user.mockResolvedValue(null);
    expect((await request()).status).toBe(404);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("rejects a signed link from a different signed-in account", async () => {
    mocks.user.mockResolvedValue({ id: otherId });
    expect((await request()).status).toBe(404);
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it("returns 404 when the owner photo file is unavailable", async () => {
    mocks.user.mockResolvedValue({ id: ownerId });
    mocks.read.mockRejectedValue(Object.assign(new Error("Missing file"), { code: "ENOENT" }));
    expect((await request()).status).toBe(404);
  });

  it("serves valid private evidence to its workspace owner", async () => {
    mocks.user.mockResolvedValue({ id: ownerId });
    const response = await request();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });
});

