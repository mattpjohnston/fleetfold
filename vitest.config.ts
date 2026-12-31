import solidPlugin from "@solidjs/vite-plugin";
import stylex from "@stylexjs/unplugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [stylex.vite({ useCSSLayers: false }), solidPlugin()],
  test: {
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
