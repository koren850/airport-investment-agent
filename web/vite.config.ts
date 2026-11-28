import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// root is web/, the build goes to web/dist (the Worker serves it), and /api goes to `wrangler dev` while developing.
export default defineConfig({
  root: "web",
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true },
  server: { proxy: { "/api": "http://localhost:8787" } },
});
