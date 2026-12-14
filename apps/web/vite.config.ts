import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const workspacePackagesDir = path.resolve(__dirname, "../../packages");
const appEntry = path.resolve(__dirname, "./src/main.tsx");

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "resolve-workspace-deps-from-app",
      resolveId(source, importer) {
        if (
          importer &&
          importer.startsWith(workspacePackagesDir) &&
          !source.startsWith(".") &&
          !source.startsWith("/") &&
          !source.startsWith("\0") &&
          !source.startsWith("@veltab/")
        ) {
          return this.resolve(source, appEntry, { skipSelf: true });
        }
        return null;
      },
    },
  ],
  resolve: {
    // Pin the shared packages to their workspace source: bun copies
    // file: dependencies (including any nested node_modules), which
    // would otherwise duplicate @veltab/ui module instances and
    // break its React contexts (sidebar, tooltip).
    alias: [
      { find: "@", replacement: path.resolve(__dirname, "./src") },
      {
        find: /^@veltab\/console\/(.+)$/,
        replacement: path.resolve(__dirname, "../../packages/console/src/$1"),
      },
      {
        find: /^@veltab\/ui\/(.+)$/,
        replacement: path.resolve(__dirname, "../../packages/ui/src/$1"),
      },
    ],
    dedupe: ["react", "react-dom"],
  },
  build: {
    // Embedded into the Go binary via internal/webui go:embed.
    outDir: "../../internal/webui/dist",
    emptyOutDir: true,
  },
  server: {
    proxy: {
      "/api": "http://127.0.0.1:8080",
      "/takeover": "http://127.0.0.1:8080",
      "/cdp": "http://127.0.0.1:8080",
      "/mcp": "http://127.0.0.1:8080",
    },
  },
});
