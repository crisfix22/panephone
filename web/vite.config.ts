import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const server = process.env.PANEPHONE_SERVER || process.env.DEVICE_LAB_SERVER || "http://127.0.0.1:4300";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": server,
      "/ws": { target: server.replace(/^http/, "ws"), ws: true },
    },
  },
});
