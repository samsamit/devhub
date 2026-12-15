import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type UserConfig } from "vite-plus";

// The plugins are typed against upstream Vite; Vite+ bundles its own copy, so
// the types differ though the plugins run fine. Cast once here.
const plugins = [react(), tailwindcss()] as unknown as UserConfig["plugins"];

// The API and the event WebSocket live on the dev-hub server (`pnpm dev:server`).
const api = `http://127.0.0.1:${process.env.DEV_HUB_PORT ?? 5274}`;

export default defineConfig({
  plugins,
  server: { proxy: { "/api": { target: api, ws: true } } },
  // `pnpm start` serves web/dist from the dev-hub server on this machine, so
  // one large bundle is fine; no size warning on every start.
  build: { chunkSizeWarningLimit: 4096 },
});
