import path from "node:path"
import { defineConfig, mergeConfig } from "vitest/config"

import viteConfig from "./vite.config.ts"

const vitestEntryPath = path.resolve(process.cwd(), "node_modules/vitest/dist/index.js")

export default mergeConfig(
    viteConfig,
    defineConfig({
        plugins: [
            {
                name: "vitest-canonical-entry-path",
                enforce: "pre",
                resolveId(id) {
                    // On Windows, `npm --prefix e:\...` with a lowercase drive
                    // letter loads Vitest's worker entry via `file:///e:/...`
                    // while Vite's realpathSync.native resolves externalized
                    // imports to `file:///E:/...`. Node's ESM cache keys on URL
                    // string, so that splits vitest's suite/runner state into
                    // two module instances. Resolving `vitest` from cwd keeps
                    // its URL identical to the worker's own instance.
                    if (id === "vitest") {
                        return { id: vitestEntryPath, external: true }
                    }
                },
            },
        ],
        test: {
            environment: "jsdom",
            exclude: ["tests/e2e/**", "node_modules/**", "dist/**"],
            globals: true,
            setupFiles: ["./src/test/setup.ts"],
        },
    }),
)
