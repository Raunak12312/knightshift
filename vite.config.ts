import { defineConfig } from "vitest/config";

export default defineConfig({
  // relative asset paths, so the build works under https://<user>.github.io/<repo>/
  base: "./",
  worker: { format: "es" },
  build: { target: "es2022", sourcemap: true },
  test: { environment: "node", include: ["tests/**/*.test.ts"], testTimeout: 60_000 },
});
