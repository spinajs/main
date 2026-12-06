import type { ExecuteLimits } from './limits.ts';

export interface SandboxParams {
  maxDocsCalls: number;
  maxResultChars: number;
  maxLogChars: number;
}

export function sandboxParams(limits: ExecuteLimits): SandboxParams {
  return { maxDocsCalls: limits.maxDocsCalls, maxResultChars: limits.maxResultChars, maxLogChars: limits.maxLogChars };
}

// Plain JavaScript that runs inside the sandbox, shared by every engine. It holds no
// security boundary: agent code shares this global scope, so the host re-checks sizes.
// Built-ins are captured before agent code runs so that patching them changes only
// the agent's own view.
export const HARNESS_CORE_SOURCE = String.raw`
const __stringify = JSON.stringify;
const __freeze = Object.freeze;
const __langAliases = new Map([["ts", "typescript"], ["js", "javascript"], ["sh", "bash"], ["shell", "bash"], ["yml", "yaml"], ["md", "markdown"]]);

function __normalizeLang(lang) {
  const lower = String(lang).toLowerCase();
  return __langAliases.get(lower) || lower;
}

class Page {
  #data;
  constructor(data) {
    this.#data = data;
    this.id = data.id;
    this.title = data.title;
    this.package = data.package;
    this.url = data.url;
    this.rawUrl = data.rawUrl;
    this.markdown = data.markdown;
    if (typeof data.score === "number") this.score = data.score;
    __freeze(this);
  }
  sections() { return this.#data.sections.map((s) => ({ ...s })); }
  section(slug) {
    const found = this.#data.sections.find((s) => s.slug === slug);
    return found ? { ...found } : undefined;
  }
  codeBlocks(lang) {
    const want = lang === undefined ? undefined : __normalizeLang(lang);
    return this.#data.codeBlocks.filter((c) => want === undefined || __normalizeLang(c.lang) === want).map((c) => ({ ...c }));
  }
  links() { return this.#data.links.map((l) => ({ ...l })); }
  toJSON() { return { id: this.id, title: this.title, package: this.package, url: this.url }; }
}

function __createDocs(rpc, maxCalls) {
  let calls = 0;
  const call = async (name, args) => {
    calls += 1;
    if (calls > maxCalls) throw new Error("docs call budget exceeded: at most " + maxCalls + " docs calls per execution");
    return rpc[name](...args);
  };
  const toPages = (list) => list.map((data) => new Page(data));
  return __freeze({
    search: async (query, opts) => toPages(await call("search", [query, opts])),
    page: async (id) => {
      const data = await call("page", [id]);
      return data ? new Page(data) : undefined;
    },
    load: async (ids) => toPages(await call("load", [ids])),
    pages: async (opts) => call("pages", [opts]),
    packages: async () => call("packages", []),
  });
}

function __formatArg(value) {
  if (typeof value === "string") return value;
  try {
    const json = __stringify(value);
    return json === undefined ? String(value) : json;
  } catch {
    return String(value);
  }
}

function __createConsole(logs, maxChars) {
  let used = 0;
  let dropped = 0;
  const write = (prefix) => (...args) => {
    const line = prefix + args.map(__formatArg).join(" ");
    if (used + line.length > maxChars) {
      dropped += 1;
      return;
    }
    used += line.length;
    logs.push(line);
  };
  return {
    api: __freeze({ log: write(""), info: write("[info] "), debug: write("[debug] "), warn: write("[warn] "), error: write("[error] ") }),
    dropped: () => dropped,
  };
}

function __replacer(_key, value) {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Map) return Object.fromEntries(value);
  if (value instanceof Set) return Array.from(value);
  return value;
}

function __errorMessage(err) {
  return err instanceof Error ? err.message : __formatArg(err);
}

function __describeError(err) {
  if (err instanceof Error) {
    return { name: err.name, message: err.message, stack: typeof err.stack === "string" ? err.stack : "" };
  }
  return { name: "Error", message: "thrown value: " + __formatArg(err), stack: "" };
}

async function __evaluate(run, rpc, params) {
  const logs = [];
  const output = __createConsole(logs, params.maxLogChars);
  const docs = __createDocs(rpc, params.maxDocsCalls);
  let value;
  try {
    value = await run.call(undefined, docs, output.api);
  } catch (err) {
    return { ok: false, error: __describeError(err), logs, droppedLogs: output.dropped() };
  }
  try {
    const json = __stringify(value === undefined ? null : value, __replacer);
    const text = json === undefined ? "null" : json;
    return { ok: true, json: text.slice(0, params.maxResultChars), totalChars: text.length, logs, droppedLogs: output.dropped() };
  } catch (err) {
    const error = { name: "TypeError", message: "the returned value is not JSON-serialisable: " + __errorMessage(err), stack: "" };
    return { ok: false, error, logs, droppedLogs: output.dropped() };
  }
}
`;
