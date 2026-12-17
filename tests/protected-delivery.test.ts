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
