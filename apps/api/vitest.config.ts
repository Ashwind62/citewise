import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/unit/**/*.test.ts"],
    environment: "node",
    env: {
      NODE_ENV: "test",
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://app_user:app_dev_password@localhost:5432/citewise_test",
      STORAGE_DIR: "./data/test-uploads",
    },
    testTimeout: 30_000,
  },
});
