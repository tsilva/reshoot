import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dist = process.env.NEXT_DEV_OUTPUT_DIR || ".next";
const read = file => JSON.parse(readFileSync(join(dist, file), "utf8"));
const { config } = read("required-server-files.json");
const routes = read("server/app-paths-manifest.json");

assert.equal(config.experimental.runtimeServerDeploymentId, false,
  "Prebuilt functions must start without NEXT_DEPLOYMENT_ID at runtime");
if (process.env.NEXT_R2 === "true") {
  const expected = process.env.VERCEL_DEPLOYMENT_ID;
  assert.match(expected ?? "", /^gha-\d+-\d+$/, "Missing delivery release ID");
  assert.equal(config.deploymentId, expected, "Wrong build-time deployment ID");
}

function checkSharp(route, expected) {
  assert.ok(routes[route], `Missing route ${route}`);
  const { files } = read(`server/${routes[route]}.nft.json`);
  const hasSharp = files.some(file => /\/node_modules\/(sharp\/|@img\/sharp-)/.test(file));
  assert.equal(hasSharp, expected, `Unexpected Sharp dependency trace for ${route}`);
}

for (const page of ["/page", "/projects/page", "/projects/[projectId]/page"]) {
  checkSharp(page, false);
}
for (const route of [
  "/api/projects/[projectId]/uploads/finalize/route",
  "/api/projects/[projectId]/download/route",
  "/.well-known/workflow/v1/flow/route",
]) {
  checkSharp(route, true);
}
console.log("Verified deployment ID and Sharp placement in server functions.");
