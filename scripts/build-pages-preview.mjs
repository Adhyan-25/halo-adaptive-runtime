import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const web = new URL("../web/", import.meta.url);
const output = process.argv[2];
if (!output) throw new Error("Usage: node scripts/build-pages-preview.mjs <empty-output-directory>");
mkdirSync(output);

const hosted = "https://halo-adhyan-25.vercel.app";
const pages = ["index.html", "why-halo.html", "guide.html", "effort.html", "plan-comparison.html"];
const assets = new Set([
  "halo-favicon.svg", "halo-logo.svg", "halo-wordmark.svg", "halo-share.png",
  "home.css", "halo-brand.css", "halo-loading-performance.css", "dark-theme.css",
  "motion-polish.css", "minimal.css", "why-halo.css", "guide.css", "style.css",
  "effort.css", "plan-comparison.css", "halo-orbit.js", "scroll-reveal.js", "home.js",
  "halo-loader.js", "theme-init.js", "theme.js", "why-halo.js", "guide.js",
  "effort.js", "effort-data.js", "benchmark-data.js", "model-catalogue.js", "benchmark-explorer.js",
]);
const routes = new Map([
  ["/", "index.html"], ["/why-halo", "why-halo.html"], ["/guide", "guide.html"],
  ...[...pages, ...assets].map((name) => ["/" + name, name]),
]);
const policy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; form-action 'none'; object-src 'none'; base-uri 'none'";

for (const name of assets) copyFileSync(new URL(name, web), join(output, name));
for (const name of pages) {
  const html = readFileSync(new URL(name, web), "utf8")
    .replace('<script defer src="/admin-nav.js"></script>', "")
    .replace(/<a\b[^>]*\bhref="\/(?:account|admin)"[^>]*>[^<]*<\/a>/gi, "")
    .replace(/\b(href|src)="(\/[^"]*|\.\/[^"]*)"/g, (_, attribute, value) => {
      const [pathname, suffix = ""] = value.replace(/^\./, "").match(/^([^?#]*)(.*)$/s).slice(1);
      const destination = routes.get(pathname);
      if (destination) return `${attribute}="./${destination}${suffix}"`;
      if (attribute === "href" && pathname === "/workbench") return `href="${hosted}/workbench${suffix}"`;
      throw new Error(`${name}: unapproved preview path ${value}`);
    })
    .replace("<head>", `<head>\n  <meta http-equiv="Content-Security-Policy" content="${policy}">\n  <meta name="robots" content="noindex">`)
    .replace(/<\/header>/i, `</header>
  <aside class="wrap" aria-label="GitHub Pages preview">
    <p style="margin-block: .6rem; font-size: .88rem;"><strong>GitHub preview:</strong> This copy has the public pages and offline demos. Account, provider keys, and model runs are only available on the <a href="${hosted}/workbench">hosted Workbench</a>.</p>
  </aside>`);
  if (/\baction=|(?:href|src)="\/(?:account|admin|api)\b/i.test(html)) {
    throw new Error(`${name}: unexpected account, admin or server-side control`);
  }
  writeFileSync(join(output, name), html);
}
writeFileSync(join(output, ".nojekyll"), "");
