const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");

const root = path.resolve(__dirname, "..");
const output = path.join(root, "public");
const staticFiles = ["index.html", "styles.css", "manifest.webmanifest", "sw.js", "icon.svg"];

fs.rmSync(output, { recursive:true, force:true });
fs.mkdirSync(output, { recursive:true });

for (const file of staticFiles) {
  fs.copyFileSync(path.join(root, file), path.join(output, file));
}

esbuild.buildSync({
  entryPoints:[path.join(root, "app.js")],
  outfile:path.join(output, "app.js"),
  bundle:true,
  platform:"browser",
  format:"iife",
  target:"es2022",
  define:{ __VERCEL__:"true" }
});
