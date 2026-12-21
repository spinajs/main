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
  /** An item that is neither a file nor a folder, such as a OneNote notebook. */
  package?: boolean;
  content: Buffer<ArrayBuffer>;
  /** Changes with the content: the cTag. */
  version: number;
  /** Changes with the content, the name and the parent: the eTag. */
  revision: number;
  created: string;
  modified: string;
}

interface UploadSession {
  path: string;
  conflictBehavior: string;
  received: Buffer<ArrayBuffer>[];
  next: number;
}

// /v1.0/drives/{drive}[/root[:/{encoded path}:][/{action}]]
const ITEM_ROUTE = /^\/v1\.0\/drives\/([^/]+)(?:\/(root)(?::\/([^:]*):)?(?:\/([A-Za-z]+))?)?$/;

// /v1.0/drives/{drive}/items/{id}
const ID_ROUTE = /^\/v1\.0\/drives\/([^/]+)\/items\/([^/]+)$/;

/**
 * An in-memory drive behind a stub of the global fetch. Graph requests are routed by path on any host that is not one
 * of the fake download, upload or monitor hosts, so a test can point fs.onedrive.graph_endpoint anywhere.
 */
export class FakeGraph {
  public readonly requests: RecordedRequest[] = [];
  public readonly items = new Map<string, FakeItem>();
  /** Children per list page; further pages follow through @odata.nextLink. */
  public pageSize = 200;
  protected readonly sessions = new Map<string, UploadSession>();
  public readonly cancelledSessions: string[] = [];
  /** Ids of items whose content was closed before it was read to its end. */
  public readonly cancelledDownloads: string[] = [];
  protected readonly operations = new Map<string, { status: string; code?: string }[]>();
  /** When set, a completed monitor answers 303 to the new item instead of a status body. */
  public monitorRedirects = false;
  /** When set, a copy Graph accepted ends as failed with this error code. */
  public copyError?: string;
  protected readonly failures: { match: (r: RecordedRequest) => boolean; status: number; code: string }[] = [];
  protected readonly lostAnswers: ((r: RecordedRequest) => boolean)[] = [];
  protected readonly interrupts: { match: (r: RecordedRequest) => boolean; action: () => Promise<unknown> }[] = [];
  /** What a PATCH onto a taken name does; Microsoft does not document it. */
  public onTakenName: 'refuse' | 'replace' | 'rename' = 'refuse';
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

  public addPackage(path: string): void {
    this.ensureParents(path);
    this.items.set(path, { ...this.newItem(false), package: true });
  }

  public content(path: string): string | undefined {
    return this.items.get(path)?.content.toString();
  }

  /** The next request `match` accepts fails with this status and Graph error code. */
  public failNext(match: (r: RecordedRequest) => boolean, status: number, code: string): void {
    this.failures.push({ match, status, code });
  }

  /** The next request `match` accepts is carried out, but the connection drops before its answer arrives. */
  public loseNextAnswer(match: (r: RecordedRequest) => boolean): void {
    this.lostAnswers.push(match);
  }

  /** The next request `match` accepts arrives at Graph only after `action` is done. */
  public interruptNext(match: (r: RecordedRequest) => boolean, action: () => Promise<unknown>): void {
    this.interrupts.push({ match, action });
  }

  /** The eTag Graph reports for the item. */
  public eTag(path: string): string {
    const item = this.items.get(path);
    return item ? `"{${item.id}},${item.revision}"` : '';
  }

  public sessionUploads(): RecordedRequest[] {
    return this.requests.filter((r) => r.url.host === UPLOAD_HOST && r.method === 'PUT');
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

    const interrupt = this.interrupts.findIndex((i) => i.match(recorded));
    if (interrupt !== -1) {
      const [i] = this.interrupts.splice(interrupt, 1);
      await i.action();
    }

    const failure = this.failures.findIndex((f) => f.match(recorded));
    if (failure !== -1) {
      const [f] = this.failures.splice(failure, 1);
      return this.error(f.status, f.code);
    }

    const response = this.route(recorded);
    const lost = this.lostAnswers.findIndex((match) => match(recorded));
    if (lost !== -1) {
      this.lostAnswers.splice(lost, 1);
      throw new TypeError('fetch failed');
    }
    // A constructed Response has no url; the client compares it with the redirect target to drop the token.
    Object.defineProperty(response, 'url', { value: recorded.url.href });
    return response;
  }

  protected route(r: RecordedRequest): Response {
    switch (r.url.host) {
      case DOWNLOAD_HOST:
        return this.download(r);
      case UPLOAD_HOST:
        return this.uploadFragment(r);
      case MONITOR_HOST:
        return this.monitor(r);
      default:
        return this.graph(r);
    }
  }

  protected graph(r: RecordedRequest): Response {
    const byId = ID_ROUTE.exec(r.url.pathname);
    if (byId && byId[1] === DRIVE_ID) {
      const path = this.pathOfId(byId[2]);
      return path === undefined ? this.error(404, 'itemNotFound') : this.itemRoute(r, `${r.method} item`, path);
    }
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
      case 'GET children':
        return this.listChildren(r, path);
      case 'GET content':
        return this.redirectToContent(path);
      case 'PUT content':
        return this.putContent(path, r.body);
      case 'POST createUploadSession':
        return this.createSession(r, path);
      case 'POST children':
        return this.createChild(r, path);
      case 'DELETE item':
        return this.deleteItem(r, path);
      case 'PATCH item':
        return this.moveItem(r, path);
      case 'POST copy':
        return this.copyItem(r, path);
      default:
        return this.error(405, `${r.method} is not routed`);
    }
  }

  protected listChildren(r: RecordedRequest, path: string): Response {
    const item = this.items.get(path);
    if (!item) return this.error(404, 'itemNotFound');
    if (!item.folder) return this.json(200, { value: [] });

    const names = this.children(path);
    const offset = Number(r.url.searchParams.get('$skiptoken') ?? 0);
    const page = names.slice(offset, offset + this.pageSize);
    const next = offset + this.pageSize < names.length ? `${r.url.origin}${r.url.pathname}?$skiptoken=${offset + this.pageSize}` : undefined;
    return this.json(200, {
      value: page.map((child) => this.toJson(child, this.items.get(child)!)),
      ...(next ? { '@odata.nextLink': next } : {}),
    });
  }

  protected redirectToContent(path: string): Response {
    const item = this.items.get(path);
    if (!item || item.folder) return this.error(404, 'itemNotFound');
    return new Response(null, { status: 302, headers: { Location: `https://${DOWNLOAD_HOST}/${item.id}` } });
  }

  protected download(r: RecordedRequest): Response {
    const id = r.url.pathname.slice(1);
    const item = [...this.items.values()].find((i) => i.id === id);
    if (!item) return this.error(404, 'itemNotFound');
    const { content } = item;
    // Pulled only when read, so a body that nobody reads is still open and its cancel shows.
    const body = new ReadableStream<Uint8Array>(
      {
        pull: (controller) => {
          if (content.length > 0) controller.enqueue(new Uint8Array(content));
          controller.close();
        },
        cancel: () => {
          this.cancelledDownloads.push(id);
        },
      },
      { highWaterMark: 0 },
    );
    return new Response(body, { status: 200 });
  }

  protected putContent(path: string, body: Buffer<ArrayBuffer>): Response {
    if (this.items.get(path)?.folder) return this.error(409, 'nameAlreadyExists');
    return this.store(path, body);
  }

  protected store(path: string, body: Buffer<ArrayBuffer>): Response {
    const existing = this.items.get(path);
    this.ensureParents(path);
    const item = existing ?? this.newItem(false);
    this.items.set(path, { ...item, content: body, version: item.version + (existing ? 1 : 0), revision: item.revision + (existing ? 1 : 0), modified: new Date().toISOString() });
    return this.json(existing ? 200 : 201, this.toJson(path, this.items.get(path)!));
  }

  protected createSession(r: RecordedRequest, path: string): Response {
    const ifMatch = r.headers.get('If-Match');
    if (ifMatch) {
      const item = this.items.get(path);
      const current = item ? (this.toJson(path, item) as { eTag: string; cTag: string }) : undefined;
      if (!current || (ifMatch !== current.eTag && ifMatch !== current.cTag)) return this.error(412, 'resourceModified');
    }
    const body = JSON.parse(r.body.toString() || '{}') as { item?: { '@microsoft.graph.conflictBehavior'?: string } };
    const id = `session-${++this.lastId}`;
    this.sessions.set(id, { path, conflictBehavior: body.item?.['@microsoft.graph.conflictBehavior'] ?? 'fail', received: [], next: 0 });
    return this.json(200, { uploadUrl: `https://${UPLOAD_HOST}/${id}`, expirationDateTime: new Date(Date.now() + 3_600_000).toISOString() });
  }

  protected uploadFragment(r: RecordedRequest): Response {
    const id = r.url.pathname.slice(1);
    const session = this.sessions.get(id);
    if (!session) return this.error(404, 'itemNotFound');
    if (r.method === 'DELETE') {
      this.sessions.delete(id);
      this.cancelledSessions.push(id);
      return new Response(null, { status: 204 });
    }
    if (r.method === 'GET') {
      return this.json(200, { nextExpectedRanges: [`${session.next}-`] });
    }
    // Real Graph answers 401 when the bearer token is sent to the pre-authenticated upload URL.
    if (r.headers.get('Authorization')) return this.error(401, 'unauthenticated');

    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(r.headers.get('Content-Range') ?? '');
    if (!range || Number(range[1]) !== session.next || Number(range[2]) - Number(range[1]) + 1 !== r.body.length) {
      return this.error(416, 'invalidRange');
    }
    session.received.push(r.body);
    session.next = Number(range[2]) + 1;
    if (session.next < Number(range[3])) {
      return this.json(202, { nextExpectedRanges: [`${session.next}-`] });
    }

    this.sessions.delete(id);
    const taken = this.items.get(session.path);
    if (taken && (taken.folder || session.conflictBehavior === 'fail')) return this.error(409, 'nameAlreadyExists');
    return this.store(session.path, Buffer.concat(session.received));
  }

  protected createChild(r: RecordedRequest, parent: string): Response {
    const parentItem = this.items.get(parent);
    if (!parentItem || !parentItem.folder) return this.error(404, 'itemNotFound');
    const body = JSON.parse(r.body.toString()) as { name: string };
    const path = parent ? `${parent}/${body.name}` : body.name;
    if (this.items.has(path)) return this.error(409, 'nameAlreadyExists');
    this.items.set(path, this.newItem(true));
    return this.json(201, this.toJson(path, this.items.get(path)!));
  }

  protected subtree(path: string): string[] {
    return [...this.items.keys()].filter((k) => k === path || k.startsWith(`${path}/`));
  }

  protected pathOfId(id: string | undefined): string | undefined {
    return [...this.items].find(([, item]) => item.id === id)?.[0];
  }

  protected deleteItem(r: RecordedRequest, path: string): Response {
    if (!this.items.has(path)) return this.error(404, 'itemNotFound');
    const ifMatch = r.headers.get('If-Match');
    if (ifMatch && ifMatch !== this.eTag(path)) return this.error(412, 'resourceModified');
    this.removeTree(path);
    return new Response(null, { status: 204 });
  }

  protected removeTree(path: string): void {
    for (const key of this.subtree(path)) this.items.delete(key);
  }

  protected moveItem(r: RecordedRequest, path: string): Response {
    const body = JSON.parse(r.body.toString()) as { name: string; parentReference?: { id: string } };
    const parent = body.parentReference ? this.pathOfId(body.parentReference.id) : this.parentOf(path);
    if (!this.items.has(path) || parent === undefined) return this.error(404, 'itemNotFound');
    const ifMatch = r.headers.get('If-Match');
    if (ifMatch && ifMatch !== this.eTag(path)) return this.error(412, 'resourceModified');

    let target = parent ? `${parent}/${body.name}` : body.name;
    const taken = this.find(target);
    // The item itself under another case is no conflict.
    if (this.items.has(taken) && taken !== path) {
      if (this.onTakenName === 'refuse') return this.error(409, 'nameAlreadyExists');
      if (this.onTakenName === 'replace') this.removeTree(taken);
      else target = `${target} 1`;
    }
    this.relocate(path, target);
    return this.json(200, this.toJson(target, this.items.get(target)!));
  }

  /** Gives the item another path, as a PATCH of any app does. */
  public relocate(path: string, target: string): void {
    for (const key of this.subtree(path)) {
      const item = this.items.get(key)!;
      this.items.delete(key);
      this.items.set(target + key.slice(path.length), key === path ? { ...item, revision: item.revision + 1 } : item);
    }
  }

  protected copyItem(r: RecordedRequest, path: string): Response {
    const body = JSON.parse(r.body.toString()) as { name: string; parentReference: { driveId: string; id: string } };
    const parent = this.pathOfId(body.parentReference.id);
    if (!this.items.has(path) || parent === undefined) return this.error(404, 'itemNotFound');
    const target = parent ? `${parent}/${body.name}` : body.name;
    const replace = r.url.searchParams.get('@microsoft.graph.conflictBehavior') === 'replace';
    const id = `op-${++this.lastId}`;

    const existing = this.items.get(target);
    if (this.copyError) {
      this.operations.set(id, [{ status: 'inProgress' }, { status: 'failed', code: this.copyError }]);
    } else if (existing && (!replace || existing.folder)) {
      this.operations.set(id, [{ status: 'inProgress' }, { status: 'failed', code: 'nameAlreadyExists' }]);
    } else {
      if (existing) this.removeTree(target);
      for (const key of this.subtree(path)) {
        this.items.set(target + key.slice(path.length), { ...this.items.get(key)!, id: `item-${++this.lastId}` });
      }
      this.operations.set(id, [{ status: 'inProgress' }, { status: 'completed' }]);
    }
    return new Response(null, { status: 202, headers: { Location: `https://${MONITOR_HOST}/${id}` } });
  }

  protected monitor(r: RecordedRequest): Response {
    const steps = this.operations.get(r.url.pathname.slice(1));
    if (!steps?.length) return this.error(404, 'itemNotFound');
    const step = steps.length > 1 ? steps.shift()! : steps[0];
    if (step.status === 'completed' && this.monitorRedirects) {
      return new Response(null, { status: 303, headers: { Location: 'https://graph.microsoft.com/v1.0/drives/drive-1/items/x' } });
    }
    return this.json(200, { status: step.status, ...(step.code ? { error: { code: step.code, message: step.code } } : {}) });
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
      eTag: this.eTag(path),
      createdDateTime: item.created,
      lastModifiedDateTime: item.modified,
      parentReference: path === '' ? { driveId: DRIVE_ID } : { driveId: DRIVE_ID, id: this.items.get(parent)?.id },
      ...this.facet(path, item),
      ...(path === '' ? { root: {} } : {}),
    };
  }

  protected facet(path: string, item: FakeItem): object {
    if (item.package) return { package: { type: 'oneNote' } };
    return item.folder ? { folder: { childCount: this.children(path).length } } : { file: { mimeType: 'application/octet-stream' } };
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
    return { id: `item-${++this.lastId}`, folder, content: Buffer.alloc(0), version: 1, revision: 1, created: now, modified: now };
  }

  protected json(status: number, body: object, headers: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
  }

  protected error(status: number, code: string): Response {
    return this.json(status, { error: { code, message: code } });
  }
}
