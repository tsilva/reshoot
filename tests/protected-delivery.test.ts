import { expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";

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

it("requires the registered protected delivery workflow without a workstation receipt", () => {
  const workflow = readFileSync(".github/workflows/production-delivery.yml", "utf8");
  expect(workflow).toMatch(/uses: tsilva\/\.github\/\.github\/workflows\/broker-next\.yml@[a-f0-9]{40}\s/);
  expect(workflow).not.toMatch(/VERCEL_TOKEN|secrets:\s*inherit/);
  expect(workflow).toContain("project_name: reshoot");
  expect(workflow).not.toMatch(/purge-homepage: true|cache-contract: true/);
  expect(existsSync(".github/workflows/public-asset-receipt.yml")).toBe(false);
});

it("limits incremental gallery verification to the first automatic delivery attempt", () => {
  const workflow = readFileSync(".github/workflows/production-delivery.yml", "utf8");
  const conditions = workflow.split("\n").map(line => line.trim()).filter(line => line.startsWith("full-handoff:"));
  expect(conditions).toEqual([
    "full-handoff: ${{ github.event_name != 'workflow_run' || github.run_attempt != 1 }}",
  ]);
});
