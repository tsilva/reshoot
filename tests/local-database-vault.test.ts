import { afterEach, describe, expect, it, vi } from "vitest";
import { createDatabasePool } from "../lib/db/connection";
import { createVaultPool, validateDatabaseSession } from "../lib/db/vault-pool.mjs";

const env = { RESHOOT_DATABASE_TRANSPORT: "agent-vault", RESHOOT_DATABASE_CONNECTION: "reshoot_database_public_placeholder",
  RESHOOT_DATABASE_BASE_URL: "http://127.0.0.1:17643/", NODE_ENV: "development", NODE_USE_ENV_PROXY: "1",
  HTTP_PROXY: "http://fake:session@127.0.0.1:8283", HTTPS_PROXY: "http://fake:session@127.0.0.1:8283" };
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
describe("explicit local database transport", () => {
  it("queues concurrent queries within the relay's six-session owner limit", async () => {
    const live = new Set<string>(); let next = 0, peak = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: URL, init: RequestInit) => {
      const body = JSON.parse(init.body as string);
      if (input.pathname.endsWith("/open")) {
        if (live.size >= 6) return new Response(null, { status: 400 });
        const connection = (++next).toString(16).padStart(48, "0");
        live.add(connection); peak = Math.max(peak, live.size);
        return Response.json({ ok: true, connection });
      }
      if (input.pathname.endsWith("/query")) {
        expect(live.has(body.connection)).toBe(true);
        await new Promise(resolve => setTimeout(resolve, 2));
        return Response.json({ ok: true, fields: [{ name: "value", dataTypeID: 23 }], rows: [["1"]] });
      }
      await new Promise(resolve => setTimeout(resolve, 2));
      live.delete(body.connection);
      return Response.json({ ok: true });
    }));
    const pool = createVaultPool(env.RESHOOT_DATABASE_BASE_URL, () => env.RESHOOT_DATABASE_BASE_URL);
    try {
      const results = await Promise.all(Array.from({ length: 18 }, () => pool.query("select 1 as value")));
      expect(results.every(result => result.rows[0].value === 1)).toBe(true);
      expect(peak).toBe(6);
    } finally { await pool.end(); }
    expect(live.size).toBe(0);
  });
  it("rejects queued acquisitions on shutdown and closes only owned sessions", async () => {
    let next = 0; const closed: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: URL, init: RequestInit) => {
      if (input.pathname.endsWith("/open")) return Response.json({ ok: true,
        connection: (++next).toString(16).padStart(48, "0") });
      closed.push(JSON.parse(init.body as string).connection);
      return Response.json({ ok: true });
    }));
    const pool = createVaultPool(env.RESHOOT_DATABASE_BASE_URL, () => env.RESHOOT_DATABASE_BASE_URL);
    const clients = await Promise.all(Array.from({ length: 6 }, () => pool.connect()));
    const queued = expect(pool.connect()).rejects.toThrow("Pool is closed");
    await pool.end(); await queued;
    clients.forEach(client => client.release());
    expect(next).toBe(6); expect(new Set(closed).size).toBe(6);
    await expect(pool.connect()).rejects.toThrow("Pool is closed");
  });
  it("returns reservations after failed opens without retrying a request", async () => {
    let opens = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: URL) => {
      if (!input.pathname.endsWith("/open")) return Response.json({ ok: true });
      if (++opens <= 6) return new Response(null, { status: 400 });
      return Response.json({ ok: true, connection: "a".repeat(48) });
    }));
    const pool = createVaultPool(env.RESHOOT_DATABASE_BASE_URL, () => env.RESHOOT_DATABASE_BASE_URL);
    for (let i = 0; i < 6; i++) await expect(pool.connect()).rejects.toThrow("Database transport failed");
    const client = await pool.connect(); client.release(); await pool.end();
    expect(opens).toBe(7);
  });
  it("keeps relay protocol requests outside Next's request cache", async () => {
    const guarded = vi.fn(async (input: URL) => {
      if (input.pathname.endsWith("/open")) return Response.json({ ok: true, connection: "a".repeat(48) });
      if (input.pathname.endsWith("/query")) return Response.json({ ok: true,
        fields: [{ name: "value", dataTypeID: 23 }], rows: [["1"]] });
      return Response.json({ ok: true });
    });
    const framework = Object.assign(vi.fn(async () => { throw new Error("request-scoped cache"); }), {
      __nextPatched: true, _nextOriginalFetch: guarded,
    });
    vi.stubGlobal("fetch", framework);
    const pool = createVaultPool(env.RESHOOT_DATABASE_BASE_URL, () => env.RESHOOT_DATABASE_BASE_URL);
    try {
      expect((await pool.query("select 1 as value")).rows).toEqual([{ value: 1 }]);
      expect(framework).not.toHaveBeenCalled();
    } finally { await pool.end(); }
    expect(guarded).toHaveBeenCalledTimes(3);
  });
  it("preserves the existing default and hosted database connection", async () => {
    const pool=createDatabasePool({ DATABASE_URL:"postgresql://synthetic:fake@127.0.0.1:1/synthetic", NODE_ENV:"production" });
    expect(pool.options.connectionString).toBe("postgresql://synthetic:fake@127.0.0.1:1/synthetic"); await pool.end();
    expect(()=>createDatabasePool({})).toThrow("DATABASE_URL is not configured");
  });
  it("preserves the missing-configuration failure even with a cached connection", async () => {
    const cached = createDatabasePool({ DATABASE_URL: "postgresql://synthetic:fake@127.0.0.1:1/synthetic" });
    vi.resetModules();
    vi.stubGlobal("reshootPool", cached);
    vi.stubEnv("DATABASE_URL", undefined);
    vi.stubEnv("RESHOOT_DATABASE_TRANSPORT", undefined);
    try { await expect(import("../lib/db/index")).rejects.toThrow("DATABASE_URL is not configured"); }
    finally { await cached.end(); }
  });
  it("accepts only a scoped, placeholder-only Development session", async () => {
    expect(validateDatabaseSession(env)).toBe(env.RESHOOT_DATABASE_BASE_URL);
    const pool=createDatabasePool(env); expect(pool.options.connectionString).toContain("placeholder.invalid"); await pool.end();
  });
  it.each([
    {NODE_ENV:"production"}, {VERCEL_ENV:"preview"}, {VERCEL:"1"}, {DATABASE_URL:"synthetic-private"},
    {DATABASE_URL_UNPOOLED:"synthetic-private"}, {RESHOOT_DATABASE_TRANSPORT:"other"},
    {RESHOOT_DATABASE_TRANSPORT:""}, {RESHOOT_DATABASE_CONNECTION:"synthetic-private"},
    {RESHOOT_DATABASE_BASE_URL:"https://example.com/"}, {NO_PROXY:"*"},
    {NODE_TLS_REJECT_UNAUTHORIZED:"0"}, {HTTP_PROXY:"http://127.0.0.1:8283"},
    {HTTPS_PROXY:"http://fake:other@127.0.0.1:8283"},
  ])("rejects hosted runs, raw credentials, bypasses and unknown transports", change=>{
    expect(()=>createDatabasePool({...env,...change})).toThrow();
  });
  it("keeps readiness disabled with the normal defaults and on hosted runs", async()=>{
    const { GET }=await import("../app/api/internal/local-database/route");
    vi.stubEnv("NODE_ENV","production"); vi.stubEnv("RESHOOT_DATABASE_TRANSPORT","agent-vault");
    expect((await GET(new Request("http://localhost/api/internal/local-database"))).status).toBe(404);
    vi.stubEnv("NODE_ENV","development"); vi.stubEnv("RESHOOT_DATABASE_TRANSPORT","");
    expect((await GET(new Request("http://localhost/api/internal/local-database"))).status).toBe(404);
  });
});
