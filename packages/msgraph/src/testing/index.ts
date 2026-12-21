import { GraphTooLarge } from '../errors.js';
import { GraphTokenSource } from '../token-source.js';
import { GraphTransport } from '../transport.js';
import type { GraphHttpRequest, GraphHttpResponse } from '../transport.js';

export type FakeGraphAnswer = Partial<GraphHttpResponse> & { json?: unknown };
export type FakeGraphHandler = (req: GraphHttpRequest) => FakeGraphAnswer | Error | Promise<FakeGraphAnswer | Error>;

/** Graph in memory: answers `METHOD url-without-query` (or a prefix ending in '*') with a handler; records every request. */
export class FakeGraphTransport extends GraphTransport {
  public readonly requests: GraphHttpRequest[] = [];
  protected readonly routes: [string, FakeGraphHandler][] = [];

  on(method: string, url: string, handler: FakeGraphHandler): this {
    this.routes.unshift([`${method} ${url}`, handler]);
    return this;
  }

  async send(req: GraphHttpRequest): Promise<GraphHttpResponse> {
    this.requests.push(req);
    const key = `${req.method} ${req.url.split('?')[0]}`;
    const hit = this.routes.find(([k]) => (k.endsWith('*') ? key.startsWith(k.slice(0, -1)) : k === key));
    if (!hit) return { status: 404, headers: { 'content-type': 'application/json' }, body: Buffer.from(JSON.stringify({ error: { code: 'itemNotFound', message: 'fake' } })) };
    const a = await hit[1](req);
    if (a instanceof Error) throw a;
    const body = a.json !== undefined ? Buffer.from(JSON.stringify(a.json)) : (a.body ?? new Uint8Array());
    if (req.maxBytes !== undefined && body.byteLength > req.maxBytes) throw new GraphTooLarge(req.maxBytes);
    return { status: a.status ?? 200, headers: { ...(a.json !== undefined ? { 'content-type': 'application/json' } : {}), ...a.headers }, body };
  }

  jsonOf(i: number): unknown {
    const b = this.requests.at(i)?.body;
    return JSON.parse(typeof b === 'string' ? b : Buffer.from(b ?? new Uint8Array()).toString('utf8'));
  }
}

export class FakeGraphTokenSource extends GraphTokenSource {
  public readonly asked: (readonly string[])[] = [];
  public forgotten = 0;
  public error: Error | null = null;
  public refused: Error = new Error('fake: Graph refused a fresh token');

  async token(scopes: readonly string[]): Promise<string> {
    this.asked.push(scopes);
    if (this.error) throw this.error;
    return `graph-token-${this.forgotten}`;
  }

  async forget(): Promise<void> {
    this.forgotten++;
  }

  refusal(): Error {
    return this.refused;
  }
}
