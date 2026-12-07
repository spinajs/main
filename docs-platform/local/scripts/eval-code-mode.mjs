// Usage: node scripts/eval-code-mode.mjs [--json <out-file>] [server args, e.g. --index <file>]
// Compares tool calls and bytes returned for 8 multi-page questions, without and with execute.
import { writeFile } from 'node:fs/promises';

import { connectStdio, resultBytes, textOf, waitUntilReady } from './support/mcp-stdio-client.mjs';

const argv = process.argv.slice(2);
const jsonAt = argv.indexOf('--json');
const jsonOut = jsonAt === -1 ? undefined : argv[jsonAt + 1];
const serverArgs = jsonAt === -1 ? argv : [...argv.slice(0, jsonAt), ...argv.slice(jsonAt + 2)];

function hitIds(result) {
  const hits = result.structuredContent?.hits;
  if (!Array.isArray(hits)) throw new Error('search_docs returned no structuredContent.hits; update hitIds() to dl\'s result shape');
  return [...new Set(hits.map((h) => h.pageId).filter((id) => typeof id === 'string'))];
}

async function searchThenRead(call, args) {
  for (const id of hitIds(await call('search_docs', args))) await call('get_page', { id });
}

const questions = [
  {
    name: 'ORM code samples that use savepoints',
    classic: (call) => searchThenRead(call, { query: 'savepoint', package: 'orm', limit: 10 }),
    code: [
      'const pages = await docs.search("savepoint", { package: "orm", limit: 10 });',
      'return pages.flatMap((p) => p.codeBlocks("ts").filter((c) => c.code.includes("savepoint")).map((c) => ({ url: c.url, code: c.code }))).slice(0, 10);',
    ].join('\n'),
  },
  {
    name: 'Every npm install command in the docs',
    classic: (call) => searchThenRead(call, { query: 'npm install', limit: 25 }),
    code: [
      'const ids = (await docs.pages()).map((p) => p.id);',
      'const found = new Set();',
      'for (let i = 0; i < ids.length; i += 50) {',
      '  for (const page of await docs.load(ids.slice(i, i + 50))) {',
      '    for (const block of page.codeBlocks()) for (const line of block.code.split("\\n")) if (line.trim().startsWith("npm install")) found.add(line.trim());',
      '  }',
      '}',
      'return [...found].sort();',
    ].join('\n'),
  },
  {
    name: 'Decorators shown in code samples, with the first page using each',
    classic: (call) => searchThenRead(call, { query: 'decorator', limit: 25 }),
    code: [
      'const pages = await docs.search("decorator", { limit: 25 });',
      'const first = {};',
      'for (const p of pages) for (const c of p.codeBlocks("ts")) for (const m of c.code.matchAll(/@([A-Z]\\w+)\\(/g)) first[m[1]] ??= c.url;',
      'return first;',
    ].join('\n'),
  },
  {
    name: 'Pages outside configuration that link into configuration',
    classic: (call) => searchThenRead(call, { query: 'configuration', limit: 25 }),
    code: [
      'const ids = (await docs.pages()).filter((p) => p.package !== "configuration").map((p) => p.id);',
      'const out = [];',
      'for (let i = 0; i < ids.length; i += 50) for (const p of await docs.load(ids.slice(i, i + 50))) if (p.links().some((l) => l.targetId.startsWith("configuration"))) out.push(p.url);',
      'return out;',
    ].join('\n'),
  },
  {
    name: 'Outline of the http package (level-2 headings per page)',
    classic: (call) => searchThenRead(call, { query: 'http', package: 'http', limit: 25 }),
    code: [
      'const ids = (await docs.pages({ package: "http" })).map((p) => p.id);',
      'const out = [];',
      'for (let i = 0; i < ids.length; i += 50) for (const p of await docs.load(ids.slice(i, i + 50))) out.push({ page: p.title, sections: p.sections().filter((s) => s.depth === 2).map((s) => s.heading) });',
      'return out;',
    ].join('\n'),
  },
  {
    name: 'Mermaid diagrams in the orm package',
    classic: (call) => searchThenRead(call, { query: 'diagram', package: 'orm', limit: 25 }),
    code: [
      'const ids = (await docs.pages({ package: "orm" })).map((p) => p.id);',
      'const out = [];',
      'for (let i = 0; i < ids.length; i += 50) for (const p of await docs.load(ids.slice(i, i + 50))) for (const c of p.codeBlocks("mermaid")) out.push(c.url);',
      'return out;',
    ].join('\n'),
  },
  {
    name: 'Sections whose heading mentions transactions',
    classic: (call) => searchThenRead(call, { query: 'transaction', limit: 25 }),
    code: [
      'const pages = await docs.search("transaction", { limit: 25 });',
      'return pages.flatMap((p) => p.sections().filter((s) => /transaction/i.test(s.heading)).map((s) => ({ heading: s.heading, url: s.url })));',
    ].join('\n'),
  },
  {
    name: 'Packages without a page about testing',
    classic: async (call) => {
      const listed = await call('list_packages', {});
      const packages = Array.isArray(listed.structuredContent?.packages) ? listed.structuredContent.packages : [];
      for (const p of packages) await call('search_docs', { query: 'testing', package: p.package, limit: 3 });
    },
    code: [
      'const tested = new Set((await docs.pages()).filter((p) => /test/i.test(p.title)).map((p) => p.package));',
      'return (await docs.packages()).map((p) => p.package).filter((name) => !tested.has(name));',
    ].join('\n'),
  },
];

const client = await connectStdio(serverArgs);
await waitUntilReady(client);
const rows = [];
for (const q of questions) {
  let calls = 0;
  let bytes = 0;
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    calls += 1;
    bytes += resultBytes(result);
    return result;
  };
  await q.classic(call);
  const executed = await client.callTool({ name: 'execute', arguments: { code: q.code } });
  const executeBytes = resultBytes(executed) + new TextEncoder().encode(q.code).length;
  rows.push({
    question: q.name,
    classicCalls: calls,
    classicBytes: bytes,
    executeCalls: 1,
    executeBytes,
    executeError: executed.isError === true ? textOf(executed).slice(0, 200) : undefined,
    ratio: bytes === 0 ? null : Number((executeBytes / bytes).toFixed(3)),
  });
}
await client.close();

console.log('| question | classic calls | classic bytes | execute bytes (incl. code) | ratio |');
console.log('|---|---|---|---|---|');
for (const r of rows) {
  console.log(`| ${r.question} | ${r.classicCalls} | ${r.classicBytes} | ${r.executeBytes}${r.executeError ? ' (error)' : ''} | ${r.ratio ?? '-'} |`);
}
if (jsonOut) await writeFile(jsonOut, JSON.stringify({ at: new Date().toISOString(), rows }, null, 2));
