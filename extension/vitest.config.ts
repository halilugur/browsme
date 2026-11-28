import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@browsme/shared": path.resolve(__dirname, "../shared/src/index.ts"),
      "@browsme/bridge": path.resolve(__dirname, "../bridge/src/index.ts")
    }
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"]
  }
});
