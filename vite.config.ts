import solidPlugin from "@solidjs/vite-plugin";
import stylex from "@stylexjs/unplugin";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    stylex.vite({
      useCSSLayers: true,
      lightningcssOptions: { minify: true },
    }),
    solidPlugin(),
  ],
  build: {
    target: "es2023",
  },
});
