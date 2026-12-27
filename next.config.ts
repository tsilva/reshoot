import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";
import { withWorkflow } from "workflow/next";
import { requireProductionClerkConfiguration } from "./lib/auth/config";

requireProductionClerkConfiguration(process.env);

const storageHostname = process.env.R2_ENDPOINT
  ? new URL(process.env.R2_ENDPOINT).hostname
  : null;

const handoffSourceMaps = process.env.SENTRY_MAP_HANDOFF === "true";

async function injectServerDebugIds({ distDir }: { distDir: string }) {
  const cli = process.env.SENTRY_HANDOFF_CLI;
  if (!cli || !isAbsolute(cli)) {
    throw new Error("Missing the verified Sentry CLI for the source-map handoff.");
  }
  execFileSync(cli, ["sourcemaps", "inject", "."], {
    cwd: resolve(distDir, "server"),
    env: { HOME: process.env.RUNNER_TEMP, NODE_ENV: "production" },
    stdio: "inherit",
  });
}

const nextConfig: NextConfig = {
  ...(process.env.NEXT_R2 === "true" ? {
    assetPrefix: "https://assets-reshoot.tsilva.eu/site-assets/next",
    deploymentId: process.env.VERCEL_DEPLOYMENT_ID,
    env: { RESHOOT_SAMPLE_DIGESTS: readFileSync(".sample-digests.json", "utf8") },
  } : {}),
  // Prebuilt functions receive the release ID at build time.
  experimental: { runtimeServerDeploymentId: false },
  productionBrowserSourceMaps: handoffSourceMaps,
  ...(handoffSourceMaps ? { turbopack: { debugIds: true } } : {}),
  poweredByHeader: false,
  // Match Sentry's existing webpack debug-only removal in Turbopack builds.
  compiler: {
    ...(process.env.NODE_ENV === "production" ? { define: { __SENTRY_DEBUG__: false } } : {}),
    ...(handoffSourceMaps ? { runAfterProductionCompile: injectServerDebugIds } : {}),
  },
  ...(process.env.RESHOOT_DATABASE_TRANSPORT === "agent-vault"
    ? { logging: false as const, skipProxyUrlNormalize: true } : {}),
  ...(process.env.RESHOOT_DATABASE_TRANSPORT === "agent-vault" && process.env.RESHOOT_VAULT_TSCONFIG
    ? { typescript: { tsconfigPath: process.env.RESHOOT_VAULT_TSCONFIG } } : {}),
  distDir: process.env.NEXT_DEV_OUTPUT_DIR || ".next",
  reactStrictMode: true,
  images: storageHostname
    ? {
        remotePatterns: [
          {
            protocol: "https",
            hostname: storageHostname,
            pathname: "/**",
          },
        ],
      }
    : undefined,
};

const isHostedBuild = process.env.VERCEL === "1" && Boolean(process.env.VERCEL_DEPLOYMENT_ID);

const sentryConfig = withSentryConfig(nextConfig, {
  useRunAfterProductionCompileHook: isHostedBuild && !handoffSourceMaps ? undefined : false,
  authToken: isHostedBuild && !handoffSourceMaps ? process.env.SENTRY_AUTH_TOKEN : undefined,
  sourcemaps: { disable: handoffSourceMaps || !isHostedBuild || !process.env.SENTRY_AUTH_TOKEN },
  // For all available options, see:
  // https://www.npmjs.com/package/@sentry/webpack-plugin#options

  org: "tsilva",

  project: "reshoot",

  // Only print logs for uploading source maps in CI
  silent: !process.env.CI,

  // For all available options, see:
  // https://docs.sentry.io/platforms/javascript/guides/nextjs/manual-setup/

  // Upload a larger set of source maps for prettier stack traces (increases build time)
  widenClientFileUpload: true,

  // Uncomment to route browser requests to Sentry through a Next.js rewrite to circumvent ad-blockers.
  // This can increase your server load as well as your hosting bill.
  // Note: Check that the configured route will not match with your Next.js middleware, otherwise reporting of client-
  // side errors will fail.
  // tunnelRoute: "/monitoring",

  webpack: {
    disableSentryConfig: !isHostedBuild,
    // Enables automatic instrumentation of Vercel Cron Monitors. (Does not yet work with App Router route handlers.)
    // See the following for more information:
    // https://docs.sentry.io/product/crons/
    // https://vercel.com/docs/cron-jobs
    automaticVercelMonitors: true,

    // Tree-shaking options for reducing bundle size
    treeshake: {
      // Automatically tree-shake Sentry logger statements to reduce bundle size
      removeDebugLogging: true,
    },
  },
});

export default withWorkflow(sentryConfig);
