import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

// The SPA is its own package: Vite's root is `app/`, and the build output is the
// static directory the host serves. Vite is never started from the repo root.
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [svelte(), tailwindcss()],
  resolve: { alias: { $lib: fileURLToPath(new URL("./render", import.meta.url)) } },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
