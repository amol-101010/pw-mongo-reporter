import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // discovery.test.ts belongs to the report viewer (it imports the viewer's src/discovery), not to this package.
    exclude: ["test/discovery.test.ts", "node_modules/**", "dist/**"],
  },
});
