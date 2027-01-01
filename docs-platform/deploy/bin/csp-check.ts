import { parseArgs } from "node:util";
import { chromium } from "playwright";

const { values } = parseArgs({
  options: {
    origin: { type: "string" },
    page: { type: "string", multiple: true, default: ["/", "/docs/", "/di/01-registering-services/", "/di/05-child-containers/"] },
    query: { type: "string", default: "container" },
  },
});
if (!values.origin) throw new Error("--origin is required");
const origin = values.origin;

const violations: string[] = [];
const browser = await chromium.launch();
try {
  const context = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] });
  const page = await context.newPage();
  await page.exposeFunction("reportCspViolation", (entry: string) => {
    violations.push(entry);
  });
  await page.addInitScript({
    content:
      "document.addEventListener('securitypolicyviolation', (e) => reportCspViolation(location.pathname + ': ' + e.violatedDirective + ' ' + e.blockedURI));",
  });
  for (const path of values.page) {
    const response = await page.goto(new URL(path, origin).href, { waitUntil: "networkidle" });
    if (!response?.ok()) throw new Error(`${path}: HTTP ${response?.status() ?? "no response"}`);
    const diagrams = await page.locator(".mermaid-diagram svg").count();
    if (diagrams > 0) console.log(`${path}: ${diagrams} Mermaid SVGs`);
  }

  // The copy button fetches the page's raw Markdown, which connect-src must allow.
  const copy = page.locator("button.markdown-copy").first();
  await copy.click();
  // Not waitForFunction: it evaluates its code inside the page, where the CSP forbids eval.
  await copy.and(page.getByText("Copied", { exact: true })).waitFor();
  console.log("copy Markdown button: Copied");

  // Loads Pagefind's module and WASM under the page's CSP, the path the search box takes.
  const hits: unknown = await page.evaluate(
    `import('/pagefind/pagefind.js').then((pagefind) => pagefind.search(${JSON.stringify(values.query)})).then((search) => search.results.length)`,
  );
  if (typeof hits !== "number" || hits === 0) throw new Error(`Pagefind search for "${values.query}" returned ${String(hits)}`);
  console.log(`Pagefind: ${hits} results for "${values.query}"`);
} finally {
  await browser.close();
}

for (const violation of violations) console.log(`::error::CSP violation ${violation}`);
if (violations.length > 0) process.exitCode = 1;
else console.log(`no CSP violations on ${values.page.length} pages`);
