import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

vi.mock("server-only", () => ({}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it("keeps local builds independent of the public bucket", async () => {
  vi.stubEnv("RESHOOT_SAMPLE_DIGESTS", undefined);
  const { sampleProducts } = await import("../lib/sample-products");
  expect(sampleProducts).toHaveLength(3);
  for (const product of sampleProducts) {
    expect(product.angles).toHaveLength(8);
    for (const { image } of product.angles) {
      expect(image.sources).toBeUndefined();
      expect(readFileSync("public" + image.src).length).toBeGreaterThan(0);
    }
  }
});

it("fails closed on missing public sample tokens", async () => {
  vi.stubEnv("RESHOOT_SAMPLE_DIGESTS", "{}");
  await expect(import("../lib/sample-products")).rejects.toThrow("Missing sample digest");
});

it("ties every responsive URL to its exact digest and width", async () => {
  vi.stubEnv("RESHOOT_SAMPLE_DIGESTS", undefined);
  const local = await import("../lib/sample-products");
  const index: Record<string, string> = {};
  const register = (key: string) => {
    index[key] = createHash("sha256").update(key).digest("hex");
  };
  for (const product of local.sampleProducts) {
    for (const angle of product.angles) {
      for (const width of [480, 768, 1254]) {
        register(`responsive/display/${product.id}/${angle.id}/${width}.webp`);
      }
    }
    for (const width of [120, 240, 480, 960]) {
      register(`responsive/example-uploads/${product.id}/${width}.webp`);
    }
  }
  for (const { width } of local.openingSampleSources) register(`display/linen-doll/front-${width}.avif`);
  vi.resetModules();
  vi.stubEnv("RESHOOT_SAMPLE_DIGESTS", JSON.stringify(index));
  const { sampleProducts, openingSampleSources } = await import("../lib/sample-products");
  const verify = (src: string, width: number) => {
    const url = new URL(src);
    const path = url.pathname.split("/assets/samples/")[1];
    const digest = index[path];
    expect(digest).toBeDefined();
    expect(path).toMatch(new RegExp(`[-/]${width}[.](webp|avif)$`));
    expect(src).toBe(`https://assets-reshoot.tsilva.eu/site-assets/${digest}/assets/samples/${path}?v=${digest}`);
  };
  for (const { src, width } of openingSampleSources) verify(src, width);
  for (const product of sampleProducts) {
    for (const photo of [product.upload, ...product.angles.map(angle => angle.image)]) {
      verify(photo.src, photo.width);
      for (const item of photo.sources!.split(", ")) {
        const [src, width] = item.split(" ");
        verify(src, parseInt(width, 10));
      }
    }
  }
});
