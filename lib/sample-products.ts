import "server-only";
type SampleProductSource = {
  id: string;
  label: string;
  description: string;
};

const views = [
  { id: "front", label: "Front" },
  { id: "front-three-quarter", label: "Right three-quarter" },
  { id: "right-profile", label: "Right profile" },
  { id: "back-right-three-quarter", label: "Back-right three-quarter" },
  { id: "back", label: "Back" },
  { id: "back-left-three-quarter", label: "Back-left three-quarter" },
  { id: "left-profile", label: "Left profile" },
  { id: "front-left-three-quarter", label: "Left three-quarter" },
] as const;

const productSources: SampleProductSource[] = [
  {
    id: "linen-doll",
    label: "Linen doll",
    description: "linen doll",
  },
  {
    id: "ceramic-mug",
    label: "Ceramic mug",
    description: "cobalt-blue ceramic mug",
  },
  {
    id: "leather-handbag",
    label: "Leather handbag",
    description: "cognac leather handbag",
  },
];

const digests: Record<string, string> | null = process.env.RESHOOT_SAMPLE_DIGESTS
  ? JSON.parse(process.env.RESHOOT_SAMPLE_DIGESTS) : null;

function source(path: string) {
  const local = "/assets/samples/" + path;
  if (!digests) return local;
  const digest = digests[path];
  if (!/^[a-f0-9]{64}$/.test(digest)) throw Error("Missing sample digest for " + path);
  return "https://assets-reshoot.tsilva.eu/site-assets/" + digest + local + "?v=" + digest;
}

function photo(stem: string, extension: string, widths: number[]) {
  const width = widths[widths.length - 1];
  const variant = (size: number) => source("responsive/" + stem + "/" + size + ".webp");
  return {
    src: digests ? variant(width) : source(stem + "." + extension),
    width, height: width,
    sources: digests ? widths.map(size => variant(size) + " " + size + "w").join(", ") : undefined,
  };
}

export const sampleProducts = productSources.map(product => ({
  ...product,
  upload: photo("example-uploads/" + product.id, "jpg", [120, 240, 480, 960]),
  angles: views.map(view => ({
    ...view,
    image: photo("display/" + product.id + "/" + view.id, "webp", [480, 768, 1254]),
  })),
}));

export type SampleProduct = (typeof sampleProducts)[number];

export const openingSampleSources = [384, 640, 750, 828, 1080, 1254].map(width => ({
  src: source("display/linen-doll/front-" + width + ".avif"), width,
}));
