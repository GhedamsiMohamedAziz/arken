import { defineConfig } from "vitest/config";

// Unit tests live next to the code (src/**/*.test.ts). The legacy tsx scripts
// in test/ (tenant-isolation e2e, plans/metering standalone) are NOT vitest
// suites — keep them out of the include glob.
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    setupFiles: ["./vitest.setup.ts"],
  },
});
