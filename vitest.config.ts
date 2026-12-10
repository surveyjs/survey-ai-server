import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.tests.ts"],
    testTimeout: 30000,
  },
});
