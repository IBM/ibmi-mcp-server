import tsconfigPaths from "vite-tsconfig-paths";
import { defineConfig } from "vitest/config";

/**
 * Live tests against a real Mapepire server (`npm run test:live`). Not part
 * of `npm test` or CI: they need an IBM i, named by LIVE_MAPEPIRE_* variables
 * (see tests/live/basicQueryOnly.live.ts), and skip without one.
 */
export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    environment: "node",
    setupFiles: ["./tests/setup.ts"],
    testTimeout: 60000,
    include: ["tests/live/**/*.live.ts"],
  },
});
