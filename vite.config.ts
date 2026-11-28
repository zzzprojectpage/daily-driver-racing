import { defineConfig } from "vite";

// public/ holds the HDRI and copies of the car GLBs (see scripts/copy-assets.mjs).
// AGENTS.md: serve assets so cars.json and the GLBs load at /assets/...
export default defineConfig({
  base: "./",
  publicDir: "public",
  server: {
    // HOST/PORT come from OhMyGame's preview runner.
    host: process.env.HOST,
    port: Number(process.env.PORT) || 5173,
  },
  preview: {
    host: process.env.HOST,
    port: Number(process.env.PORT) || 4173,
  },
});
