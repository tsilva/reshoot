import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  execute: vi.fn(), select: vi.fn(), from: vi.fn(), where: vi.fn(), limit: vi.fn(), transaction: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ db: { transaction: fixture.transaction } }));
import { GET } from "../app/api/internal/local-database/route";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("VERCEL", undefined);
  vi.stubEnv("VERCEL_ENV", undefined); vi.stubEnv("RESHOOT_DATABASE_TRANSPORT", "agent-vault");
  fixture.execute.mockResolvedValue({ rows: [{ db: "reshoot_agent_vault_dev", role: "reshoot_agent_vault_app", read_only: "on" }] });
  fixture.select.mockReturnValue({ from: fixture.from });
  fixture.from.mockReturnValue({ where: fixture.where });
  fixture.where.mockReturnValue({ limit: fixture.limit });
  fixture.limit.mockResolvedValue([{ email: "never-return-this-row", id: "private" }]);
  fixture.transaction.mockImplementation(async callback => callback({ execute: fixture.execute, select: fixture.select }));
});
afterEach(() => vi.unstubAllEnvs());

describe("isolated database readiness", () => {
  it("checks the historical lookup in a read-only transaction without exposing rows", async () => {
    const response = await GET(new Request("http://127.0.0.1:19001/api/internal/local-database"));
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result).toEqual({ ok: true, transport: "agent-vault", isolated: true,
      transaction_read_only: true, legacy_lookup_verified: true });
    expect(JSON.stringify(result)).not.toContain("never-return-this-row");
    expect(fixture.transaction).toHaveBeenCalledTimes(2);
    for (const call of fixture.transaction.mock.calls) expect(call[1]).toEqual({ accessMode: "read only" });
    expect(Object.keys(fixture.select.mock.calls[0][0])).toEqual([
      "id", "email", "displayName", "isDemo", "legacyImportCompletedAt",
    ]);
    expect(fixture.limit).toHaveBeenCalledWith(1);
  });
  it("checks database identity before any legacy lookup", async () => {
    fixture.execute.mockResolvedValue({ rows: [{ db: "wrong", role: "wrong", read_only: "on" }] });
    expect((await GET(new Request("http://localhost:19001/api/internal/local-database"))).status).toBe(503);
    expect(fixture.select).not.toHaveBeenCalled();
  });
  it("fails closed when the historical lookup fails", async () => {
    fixture.limit.mockRejectedValue(new Error("private provider details"));
    const response = await GET(new Request("http://localhost:19001/api/internal/local-database"));
    expect(response.status).toBe(503);
    expect(JSON.stringify(await response.json())).not.toContain("private provider");
  });
  it.each(["production", "preview"]) ("never enables the probe on hosted %s", async environment => {
    vi.stubEnv("VERCEL_ENV", environment);
    expect((await GET(new Request("http://localhost:19001/api/internal/local-database"))).status).toBe(404);
    expect(fixture.transaction).not.toHaveBeenCalled();
  });
  it("rejects non-loopback requests", async () => {
    expect((await GET(new Request("https://example.test/api/internal/local-database"))).status).toBe(404);
    expect(fixture.transaction).not.toHaveBeenCalled();
  });
});
