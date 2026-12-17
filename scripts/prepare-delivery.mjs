import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import sharp from "sharp";

// Only the checked-in product examples participate. Customer media never enters this build.
if (process.env.NEXT_R2 === "true") {
  const index = {};
  const root = "public/assets/samples";
  const record = (path, bytes) => {
    index[path] = createHash("sha256").update(bytes).digest("hex");
  };
  const jobs = [];
  for (const dir of ["display", "example-uploads"]) {
    for (const file of (await readdir(root + "/" + dir, { recursive: true, withFileTypes: true }))) {
      if (file.isDirectory()) continue;
      if (!file.isFile() || !/^[a-z0-9-]+\.(avif|webp|jpg)$/.test(file.name)) throw Error("Unexpected sample input");
      const source = file.parentPath + "/" + file.name;
      const path = source.slice(root.length + 1);
      const input = await readFile(source);
      record(path, input);
      if (path.endsWith(".avif")) continue;
      const stem = "responsive/" + path.replace(/\.[^.]+$/, "");
      await mkdir(root + "/" + stem, { recursive: true });
      for (const width of dir === "display" ? [480, 768, 1254] : [120, 240, 480, 960]) {
        jobs.push(async () => {
          const bytes = await sharp(input).resize(width).webp({quality: 84}).toBuffer();
          const name = stem + "/" + width + ".webp";
          await writeFile(root + "/" + name, bytes);
          record(name, bytes);
        });
      }
    }
  }
  for (let i = 0; i < jobs.length; i += 2) await Promise.all(jobs.slice(i, i + 2).map(job => job()));
  await writeFile(".sample-digests.json", JSON.stringify(index, Object.keys(index).sort()));
}
