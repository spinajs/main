export interface HeaderRule {
  pattern: string;
  headers: [string, string][];
}

// https://developers.cloudflare.com/workers/static-assets/headers/ (limits checked 2026-12-03).
const MAX_RULES = 100;
const MAX_LINE = 2000;

export function parseHeadersFile(text: string): HeaderRule[] {
  const rules: HeaderRule[] = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const number = index + 1;
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    if (line.length > MAX_LINE) throw new Error(`line ${number} is longer than ${MAX_LINE} characters`);
    if (!/^\s/.test(line)) {
      rules.push({ pattern: line.trim(), headers: [] });
      continue;
    }
    const rule = rules.at(-1);
    if (!rule) throw new Error(`line ${number}: header before any URL pattern`);
    const colon = line.indexOf(":");
    if (colon < 0) throw new Error(`line ${number}: expected "Name: value"`);
    rule.headers.push([line.slice(0, colon).trim(), line.slice(colon + 1).trim()]);
  }
  if (rules.length > MAX_RULES) throw new Error(`${rules.length} rules, Cloudflare allows ${MAX_RULES}`);
  return rules;
}

export function cspDirectives(value: string): Map<string, string[]> {
  const directives = new Map<string, string[]>();
  for (const part of value.split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name) directives.set(name, sources);
  }
  return directives;
}
