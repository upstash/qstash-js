import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: {
    // The API runs next to Vite in development. `npm start` serves both from one port.
    proxy: { "/api": "http://localhost:3000" },
  },
});
