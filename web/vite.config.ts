import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// root is web/, the build goes to web/dist (the Worker serves it), and /api goes to `wrangler dev` while developing.
// The Worker answers its own page only (src/worker/gate.ts: the Origin header must be the Worker's origin). In dev the page is on :5173,
// so the proxy sends the Worker's origin as Host and Origin. Sec-Fetch-Site passes through unchanged: a cross-site call is still refused.
const API = "http://localhost:8787";

export default defineConfig({
  root: "web",
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true },
  server: { proxy: { "/api": { target: API, changeOrigin: true, headers: { origin: API } } } },
});
