import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, "..");
const widgetsDir = resolve(root, "widgets");
const srcDir = resolve(root, "widgets-src");
const outDir = resolve(root, "widgets-built");

mkdirSync(outDir, { recursive: true });

const widgetNames = ["orders-table", "sales-chart", "order-form", "task-status", "kpi-card", "report"];

for (const name of widgetNames) {
  const srcPath = resolve(srcDir, `${name}.tsx`);
  const templatePath = resolve(widgetsDir, `${name}.html`);
  const template = readFileSync(templatePath, "utf8");

  // Bundle the React widget with esbuild
  const result = esbuild.buildSync({
    entryPoints: [srcPath],
    bundle: true,
    format: "iife",
    target: "es2020",
    minify: true,
    write: false,
    jsx: "automatic",
    loader: { ".tsx": "tsx", ".ts": "ts" },
    define: { "process.env.NODE_ENV": '"production"' },
  });

  const bundle = result.outputFiles[0].text;

  // Inline the bundle into the HTML template
  const html = template.replace("/*__EXT_APPS_BUNDLE__*/", () => bundle);
  const outPath = resolve(outDir, `${name}.html`);
  writeFileSync(outPath, html, "utf8");
  console.log(`Built ${name}.html (${(html.length / 1024).toFixed(1)} KB)`);
}

console.log("All widgets built.");