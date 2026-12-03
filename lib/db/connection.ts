import { Client, type ClientConfig, Pool } from "@neondatabase/serverless";
import { captureException } from "@sentry/nextjs";
import { Agent, WebSocket } from "undici";
import { createVaultPool, validateDatabaseSession } from "./vault-pool.mjs";

const dispatcher = new Agent({
  connect: { rejectUnauthorized: true, ecdhCurve: "X25519MLKEM768:X25519" },
});

class NeonWebSocket extends WebSocket {
  constructor(url: string | URL) {
    super(url, { dispatcher });
  }
}

class HybridNeonClient extends Client {
  constructor(config?: ClientConfig) {
    super(config);
    if (this.host.endsWith(".neon.tech")) this.neonConfig.webSocketConstructor = NeonWebSocket;
  }
}

export function createDatabasePool(env: Record<string, string | undefined> = process.env): Pool {
  if (env.RESHOOT_DATABASE_TRANSPORT !== undefined) {
    const base = validateDatabaseSession(env);
    return createVaultPool(base, () => validateDatabaseSession(env));
  }
  if (!env.DATABASE_URL) throw new Error("DATABASE_URL is not configured.");
  const pool = new Pool({ connectionString: env.DATABASE_URL, Client: HybridNeonClient });
  // The pool replaces disconnected idle clients; report the failure without an uncaught event.
  pool.on("error", (error: Error) => {
    captureException(error, { tags: { component: "database-pool" } });
  });
  return pool;
}
