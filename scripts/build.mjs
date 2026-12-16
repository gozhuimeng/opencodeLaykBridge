import { build } from "esbuild"

await build({
  entryPoints: ["src/plugin.js"],
  outfile: "dist/index.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  external: ["@opencode/plugin"],
  legalComments: "none",
  logLevel: "info",
})
