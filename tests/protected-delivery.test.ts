import { expect, it } from "vitest";
import { readFileSync } from "node:fs";

it("keeps authenticated responses out of shared caches, including static bundles", () => {
  const config = JSON.parse(readFileSync("vercel.json", "utf8"));
  expect(config.git.deploymentEnabled).toBe(false);
  expect(config.headers).toContainEqual({
    source: "/(.*)",
    headers: [
      { key: "Cloudflare-CDN-Cache-Control", value: "no-store" },
      { key: "CDN-Cache-Control", value: "no-store" },
    ],
  });
});

it("rejects shared-cache overrides on the protected application host", () => {
  const config = JSON.parse(readFileSync("vercel.json", "utf8"));
  for (const { source, headers } of config.headers) {
    for (const { key, value } of headers) {
      if (/^(cloudflare-)?cdn-cache-control$/i.test(key)) {
        expect(value.trim().toLowerCase(), source).toBe("no-store");
      }
    }
  }
});
