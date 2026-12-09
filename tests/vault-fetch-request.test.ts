import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("local Vault fetch forwarding", () => {
  it("preserves Request bodies while enforcing the reviewed destinations", () => {
    const script = `
      import assert from 'node:assert/strict';
      let sent;
      globalThis.fetch = async (input, init) => {
        sent = {body: input instanceof Request ? await input.text() : init.body,
          redirect: init.redirect, headers: new Headers(init.headers)};
        return Response.json({ok:true});
      };
      await import('./lib/access/runtime-preload.mjs');
      const headers = {'Reshoot-Database-Connection':'reshoot_database_public_placeholder'};
      await fetch(new Request('http://127.0.0.1:19001/v1/db/open', {
        method:'POST', headers, body:'{"fixture":true}'
      }));
      assert.equal(sent.body, '{"fixture":true}');
      assert.equal(sent.redirect, 'error');
      assert.equal(sent.headers.get('Reshoot-Database-Connection'), 'reshoot_database_public_placeholder');
      await assert.rejects(fetch('https://unreviewed.invalid/', {method:'POST',body:'fixture'}));
      await assert.rejects(fetch('http://127.0.0.1:19001/v1/db/open', {
        method:'POST',headers:{'Reshoot-Database-Connection':'wrong-marker'},body:'{}'}));
    `;
    const result = spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
      cwd: process.cwd(), encoding: "utf8", timeout: 15_000,
      env: {
        PATH: process.env.PATH, HOME: process.env.HOME,
        NODE_ENV: "development", NODE_USE_ENV_PROXY: "1", NEXT_DEV_OUTPUT_DIR: ".next-fixture",
        HTTP_PROXY: "http://fixture:fixture@127.0.0.1:8283",
        HTTPS_PROXY: "http://fixture:fixture@127.0.0.1:8283",
        RESHOOT_DATABASE_TRANSPORT: "agent-vault",
        RESHOOT_DATABASE_CONNECTION: "reshoot_database_public_placeholder",
        RESHOOT_DATABASE_BASE_URL: "http://127.0.0.1:19001/",
        AGENTBRIDGE_API_KEY: "agentbridge_public_placeholder",
        AGENTBRIDGE_BASE_URL: "http://127.0.0.1:8082/api/v1",
      },
    });
    expect(result.status, result.stderr).toBe(0);
  });
});
