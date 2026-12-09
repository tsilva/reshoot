import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("Development database error rendering", () => {
  it("keeps rejected database requests visible without a secondary React serialization failure", () => {
    const script = `
      import assert from 'node:assert/strict';
      import React from 'react';
      import { renderToReadableStream } from 'next/dist/compiled/react-server-dom-webpack/server.node.js';
      import { drizzle } from 'drizzle-orm/neon-serverless';
      import { sql } from 'drizzle-orm';
      import { createVaultPool } from './lib/db/vault-pool.mjs';
      const socketError = () => typeof ErrorEvent === 'function' ? new ErrorEvent('error') : new Event('error');
      async function render(client) {
        const db = drizzle({client}); const errors = [];
        async function FailedPage() { await db.execute(sql.raw("select 1")); return null; }
        const stream = renderToReadableStream(React.createElement(FailedPage), {}, {
          onError(error) { errors.push(error.message); return 'database-fixture'; }
        });
        for await (const chunk of stream) { void chunk; }
        return errors;
      }
      const before = await render({query: async () => { throw socketError(); }});
      assert.ok(before.some(message => message.includes('Only plain objects')));
      for (const failure of ['transport', 'query']) {
        let closed = 0;
        globalThis.fetch = async input => {
          if (input.pathname.endsWith('/open')) return Response.json({ok:true, connection:'a'.repeat(48)});
          if (input.pathname.endsWith('/query')) {
            if (failure === 'transport') throw socketError();
            return Response.json({ok:false,code:'08006'});
          }
          closed++; return Response.json({ok:true});
        };
        const pool = createVaultPool('http://127.0.0.1:19001/', () => {});
        try {
          const after = await render(pool);
          assert.ok(after.some(message => message.startsWith('Failed query:')));
          assert.ok(!after.some(message => message.includes('Only plain objects')));
        } finally { await pool.end(); }
        assert.equal(closed, 1);
      }
      console.log(JSON.stringify({ok:true, original_error_reproduced:true, failures_remain_visible:true,
        transport_and_query_causes_serialize:true, all_connections_closed:true}));
    `;
    const result = spawnSync(process.execPath,
      ["--conditions=react-server", "--input-type=module", "--eval", script], {
        cwd: process.cwd(), encoding: "utf8", timeout: 15_000,
        env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "development" },
      });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, original_error_reproduced: true });
  });
});
