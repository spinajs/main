// Usage: node scripts/check-execute-corpus.mjs [server args, e.g. --index <file>]
// Whole-corpus execute calls against the real docs: every page held at once, and a full scan.
import { connectStdio, textOf, waitUntilReady } from './support/mcp-stdio-client.mjs';

const cases = [
  {
    name: 'hold every page',
    code: [
      'const ids = (await docs.pages()).map((p) => p.id);',
      'const kept = [];',
      'for (let i = 0; i < ids.length; i += 50) kept.push(...(await docs.load(ids.slice(i, i + 50))));',
      'return { pages: ids.length, kept: kept.length, chars: kept.reduce((n, p) => n + p.markdown.length + p.sections().reduce((m, s) => m + s.markdown.length, 0), 0) };',
    ].join('\n'),
  },
  {
    name: 'scan every code block',
    code: [
      'const ids = (await docs.pages()).map((p) => p.id);',
      'const langs = {};',
      'for (let i = 0; i < ids.length; i += 50) for (const p of await docs.load(ids.slice(i, i + 50))) for (const c of p.codeBlocks()) langs[c.lang] = (langs[c.lang] ?? 0) + 1;',
      'return langs;',
    ].join('\n'),
  },
];

const client = await connectStdio(process.argv.slice(2));
await waitUntilReady(client);
let failed = 0;
for (const c of cases) {
  const started = Date.now();
  const result = await client.callTool({ name: 'execute', arguments: { code: c.code } });
  const ms = Date.now() - started;
  if (result.isError === true) failed += 1;
  console.log(`${result.isError === true ? 'FAIL' : 'PASS'}  ${c.name}  ${ms} ms  ${textOf(result).slice(0, 200)}`);
}
await client.close();
process.exit(failed === 0 ? 0 : 1);
