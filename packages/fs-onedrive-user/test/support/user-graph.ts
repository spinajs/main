import { setTimeout as delay } from 'node:timers/promises';
import sinon from 'sinon';
import { DRIVE_ID, DOWNLOAD_HOST, FakeGraph, MONITOR_HOST, UPLOAD_HOST } from '../../../fs-onedrive/test/support/fake-graph.js';
import type { FakeItem, RecordedRequest } from '../../../fs-onedrive/test/support/fake-graph.js';

/** Ids start at another thousand per drive, so a pre-authenticated URL shows whose drive it belongs to. */
const ID_RANGE = 1000;

/** The drive of one owner, under its own drive id. */
export class DriveGraph extends FakeGraph {
  public readonly driveId: string;

  constructor(
    public readonly owner: string,
    protected readonly range: number,
  ) {
    super();
    this.driveId = `drive-${owner}`;
    this.lastId = range * ID_RANGE;
    this.items.set('', this.newItem(true));
  }

  public owns(url: URL): boolean {
    return Math.floor(Number(/-(\d+)$/.exec(url.pathname)?.[1]) / ID_RANGE) === this.range;
  }

  public answer(request: Request): Promise<Response> {
    return this.handle(request);
  }

  protected override graph(r: RecordedRequest): Response {
    const path = r.url.pathname.replace(/^\/v1\.0\/(me\/drive|drives\/[^/]+)/, '');
    if (path === '') return this.json(200, { id: this.driveId });
    const url = new URL(r.url);
    url.pathname = `/v1.0/drives/${DRIVE_ID}${path}`;
    return super.graph({ ...r, url });
  }

  protected override copyItem(r: RecordedRequest, path: string): Response {
    const body = JSON.parse(r.body.toString()) as { parentReference: { driveId: string } };
    return body.parentReference.driveId === this.driveId ? super.copyItem(r, path) : this.error(404, 'itemNotFound');
  }

  protected override toJson(path: string, item: FakeItem): object {
    return { ...super.toJson(path, item), parentReference: { driveId: this.driveId, id: this.items.get(this.parentOf(path))?.id } };
  }
}

export interface SeenRequest {
  readonly method: string;
  readonly url: URL;
  readonly token: string | null;
}

/** Microsoft Graph with several drives: `/me/drive` is the drive of whoever the token belongs to. */
export class FakeTenant {
  public readonly seen: SeenRequest[] = [];
  /** Tokens Graph takes, with their owner. The application's token reaches every drive by its id. */
  public readonly tokens = new Map<string, string>([['app-token', 'app']]);
  /** Upper bound of a random wait before and after each answer, in milliseconds. */
  public jitter = 0;

  constructor(public readonly drives: readonly DriveGraph[]) {}

  public install(): void {
    sinon.stub(globalThis, 'fetch').callsFake(async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const token = request.headers.get('Authorization')?.replace(/^Bearer /, '') ?? null;
      this.seen.push({ method: request.method, url, token });
      await this.wait();
      const drive = this.driveOf(url, token);
      const response = drive ? await drive.answer(request) : this.unauthorized(request.url);
      await this.wait();
      return response;
    });
  }

  /** Requests that carried a token, by the owner of the token; 'nobody' for one Graph does not know. */
  public callers(): string[] {
    return [...new Set(this.seen.filter((s) => s.token !== null).map((s) => this.tokens.get(s.token ?? '') ?? 'nobody'))];
  }

  protected driveOf(url: URL, token: string | null): DriveGraph | undefined {
    if ([DOWNLOAD_HOST, UPLOAD_HOST, MONITOR_HOST].includes(url.host)) return this.drives.find((d) => d.owns(url));
    const owner = this.tokens.get(token ?? '');
    if (url.pathname.startsWith('/v1.0/me/drive')) return this.drives.find((d) => d.owner === owner);
    return owner === 'app' ? this.drives.find((d) => url.pathname.startsWith(`/v1.0/drives/${d.driveId}`)) : undefined;
  }

  protected unauthorized(url: string): Response {
    const response = new Response(JSON.stringify({ error: { code: 'InvalidAuthenticationToken', message: 'refused' } }), { status: 401, headers: { 'Content-Type': 'application/json' } });
    Object.defineProperty(response, 'url', { value: url });
    return response;
  }

  protected wait(): Promise<void> {
    return this.jitter > 0 ? delay(Math.random() * this.jitter) : Promise.resolve();
  }
}
