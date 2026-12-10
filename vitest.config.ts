import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.tests.ts"],
    globalSetup: ["tests/global-setup.ts"],
    setupFiles: ["tests/jsdom-setup.ts"],
    testTimeout: 30000,
  },
});
