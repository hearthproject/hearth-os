import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  platform: "node",
  target: "node22",
  bundle: true,
  splitting: false,
  sourcemap: true,
  clean: true,
  dts: true,
  // Bundle the workspace core package; keep third-party packages external so
  // npm resolves their platform-specific binaries (canvas, pdfjs) normally.
  noExternal: ["@hearth/core"],
  external: [
    "@napi-rs/canvas",
    "ajv",
    "cheerio",
    "docx",
    "exceljs",
    "mammoth",
    "pdfjs-dist",
    "picomatch",
    "re2js",
    "turndown",
    "turndown-plugin-gfm"
  ]
});
