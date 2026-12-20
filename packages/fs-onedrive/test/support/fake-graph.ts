import sinon from 'sinon';

export const DRIVE_ID = 'drive-1';
export const DOWNLOAD_HOST = 'download.fake.test';
export const UPLOAD_HOST = 'upload.fake.test';
export const MONITOR_HOST = 'monitor.fake.test';

export interface RecordedRequest {
  method: string;
  url: URL;
  headers: Headers;
  body: Buffer<ArrayBuffer>;
}

export interface FakeItem {
  id: string;
  folder: boolean;
  content: Buffer<ArrayBuffer>;
  version: number;
  created: string;
  modified: string;
}

// /v1.0/drives/{drive}[/root[:/{encoded path}:][/{action}]]
const ITEM_ROUTE = /^\/v1\.0\/drives\/([^/]+)(?:\/(root)(?::\/([^:]*):)?(?:\/([A-Za-z]+))?)?$/;

/**
 * An in-memory drive behind a stub of the global fetch. Graph requests are routed by path on any host that is not one
 * of the fake download, upload or monitor hosts, so a test can point fs.onedrive.graph_endpoint anywhere.
 */
export class FakeGraph {
  public readonly requests: RecordedRequest[] = [];
  public readonly items = new Map<string, FakeItem>();
  protected readonly failures: { match: (r: RecordedRequest) => boolean; status: number; code: string }[] = [];
  protected lastId = 0;

  constructor() {
    this.items.set('', this.newItem(true));
  }

  /** Scopes the provider asked a token for. */
  public readonly scopes: string[] = [];

  public install(): void {
    sinon.stub(globalThis, 'fetch').callsFake((input: string | URL | Request, init?: RequestInit) => this.handle(new Request(input, init)));
  }

  public addFile(path: string, content: string | Buffer): void {
    this.ensureParents(path);
    this.items.set(path, { ...this.newItem(false), content: Buffer.from(content) });
  }

  public addFolder(path: string): void {
    this.ensureParents(path);
    this.items.set(path, this.newItem(true));
  }

  public content(path: string): string | undefined {
    return this.items.get(path)?.content.toString();
  }

  /** The next request `match` accepts fails with this status and Graph error code. */
  public failNext(match: (r: RecordedRequest) => boolean, status: number, code: string): void {
    this.failures.push({ match, status, code });
  }

  public graphRequests(): RecordedRequest[] {
    return this.requests.filter((r) => ![DOWNLOAD_HOST, UPLOAD_HOST, MONITOR_HOST].includes(r.url.host));
  }

  protected async handle(request: Request): Promise<Response> {
    const recorded: RecordedRequest = {
      method: request.method,
      url: new URL(request.url),
      headers: request.headers,
      body: Buffer.from(await request.arrayBuffer()),
    };
    this.requests.push(recorded);

    const failure = this.failures.findIndex((f) => f.match(recorded));
    if (failure !== -1) {
      const [f] = this.failures.splice(failure, 1);
      return this.error(f.status, f.code);
    }

    const response = this.route(recorded);
    // A constructed Response has no url; the client compares it with the redirect target to drop the token.
    Object.defineProperty(response, 'url', { value: recorded.url.href });
    return response;
  }

  protected route(r: RecordedRequest): Response {
    return this.graph(r);
  }

  protected graph(r: RecordedRequest): Response {
    const match = ITEM_ROUTE.exec(r.url.pathname);
    if (!match || match[1] !== DRIVE_ID) {
      return this.error(400, 'invalidRequest');
    }
    if (!match[2]) {
      return this.json(200, { id: DRIVE_ID, driveType: 'business' });
    }

    const path = (match[3] ?? '').split('/').filter(Boolean).map(decodeURIComponent).join('/');
    return this.itemRoute(r, `${r.method} ${match[4] ?? 'item'}`, this.find(path));
  }

  protected itemRoute(r: RecordedRequest, route: string, path: string): Response {
    switch (route) {
      case 'GET item':
        return this.getItem(path);
      default:
        return this.error(405, `${r.method} is not routed`);
    }
  }

  /** OneDrive keeps the case of a name but ignores it in lookups. */
  protected find(path: string): string {
    return [...this.items.keys()].find((k) => k.toLowerCase() === path.toLowerCase()) ?? path;
  }

  protected getItem(path: string): Response {
    const item = this.items.get(path);
    return item ? this.json(200, this.toJson(path, item)) : this.error(404, 'itemNotFound');
  }

  protected toJson(path: string, item: FakeItem): object {
    const parent = this.parentOf(path);
    return {
      id: item.id,
      name: path === '' ? 'root' : path.slice(path.lastIndexOf('/') + 1),
      size: item.folder ? 0 : item.content.length,
      cTag: `"c:{${item.id}},${item.version}"`,
      eTag: `"{${item.id}},${item.version}"`,
      createdDateTime: item.created,
      lastModifiedDateTime: item.modified,
      parentReference: path === '' ? { driveId: DRIVE_ID } : { driveId: DRIVE_ID, id: this.items.get(parent)?.id },
      ...(item.folder ? { folder: { childCount: this.children(path).length } } : { file: { mimeType: 'application/octet-stream' } }),
      ...(path === '' ? { root: {} } : {}),
    };
  }

  protected children(path: string): string[] {
    const prefix = path ? `${path}/` : '';
    return [...this.items.keys()].filter((k) => k !== '' && k.startsWith(prefix) && !k.slice(prefix.length).includes('/'));
  }

  protected parentOf(path: string): string {
    return path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  }

  protected ensureParents(path: string): void {
    const segments = path.split('/');
    for (let i = 1; i < segments.length; i++) {
      const parent = segments.slice(0, i).join('/');
      if (!this.items.has(parent)) {
        this.items.set(parent, this.newItem(true));
      }
    }
  }

  protected newItem(folder: boolean): FakeItem {
    const now = new Date().toISOString();
    return { id: `item-${++this.lastId}`, folder, content: Buffer.alloc(0), version: 1, created: now, modified: now };
  }

  protected json(status: number, body: object, headers: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
  }

  protected error(status: number, code: string): Response {
    return this.json(status, { error: { code, message: code } });
  }
}
