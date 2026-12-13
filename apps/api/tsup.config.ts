import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    server: "src/server.ts",
    worker: "src/worker.ts",
    migrate: "src/db/migrate.ts",
  },
  format: ["esm"],
  platform: "node",
  target: "node20",
  outDir: "dist",
  sourcemap: true,
  clean: true,
  // The shared package is TypeScript source; bundle it into the output.
  noExternal: ["@citewise/shared"],
});
