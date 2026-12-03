import tls from "node:tls";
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

// Temporary production diagnostic for the existing Neon transport.
let observing = false;
function observeNeonTls(url: string) {
  if (observing || !URL.canParse(url)) return;
  const host = new URL(url).hostname;
  if (!host.endsWith(".neon.tech")) return;
  observing = true;
  const direct = host.replace(/-pooler(?=\.)/, "");
  const connect = tls.connect;
  let observed = false;
  tls.connect = function observeConnect(this: unknown, ...args: unknown[]) {
    const socket: tls.TLSSocket = Reflect.apply(connect, this, args);
    const servername = (args[0] as tls.ConnectionOptions | undefined)?.servername;
    if (!observed && (servername === host || servername === direct)) {
      socket.once("secureConnect", () => {
        if (observed || socket.isSessionReused()) return;
        const group = (socket.getEphemeralKeyInfo() as { name?: string })?.name;
        if (!group || !/^[a-zA-Z0-9_-]{1,48}$/.test(group)) return;
        observed = true;
        if (tls.connect === observeConnect) tls.connect = connect;
        const verified = socket.authorized
          && tls.checkServerIdentity(servername, socket.getPeerCertificate()) === undefined;
        console.info(`reshoot_neon_tls group=${group} hostnameVerified=${verified}`);
      });
    }
    return socket;
  };
}

let probed = false;
export async function probeNeonTls() {
  const url = process.env.DATABASE_URL;
  if (probed || !url || !URL.canParse(url)) return;
  const host = new URL(url).hostname;
  if (!host.endsWith(".neon.tech")) return;
  probed = true;
  observeNeonTls(url);
  await new Promise<void>(resolve => {
    const socket = new NeonWebSocket(`wss://${host}/v2`);
    const timer = setTimeout(finish, 5000);
    function finish() {
      clearTimeout(timer);
      if (socket.readyState < WebSocket.CLOSING) socket.close();
      resolve();
    }
    socket.addEventListener("open", finish, { once: true });
    socket.addEventListener("error", finish, { once: true });
  });
}

export function createDatabasePool(env: Record<string, string | undefined> = process.env): Pool {
  if (env.RESHOOT_DATABASE_TRANSPORT !== undefined) {
    const base = validateDatabaseSession(env);
    return createVaultPool(base, () => validateDatabaseSession(env));
  }
  if (!env.DATABASE_URL) throw new Error("DATABASE_URL is not configured.");
  observeNeonTls(env.DATABASE_URL);
  const pool = new Pool({ connectionString: env.DATABASE_URL, Client: HybridNeonClient });
  // The pool replaces disconnected idle clients; report the failure without an uncaught event.
  pool.on("error", (error: Error) => {
    captureException(error, { tags: { component: "database-pool" } });
  });
  return pool;
}
