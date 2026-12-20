import { UnexpectedServerError } from '@spinajs/exceptions';

import type { GraphClient, GraphPage, GraphRequest } from '../client.js';
import { errorCode } from '../error-code.js';
import type { GraphErrorBody } from '../error-code.js';
import { GraphError, GraphNotFound, GraphTooLarge } from '../errors.js';
import { drivePath, parentAndName, parentReferencePath } from '../paths.js';
import type { DriveRef } from '../paths.js';
import { GRAPH_SCOPES } from '../scopes.js';

/** The members of a Graph driveItem this package reads; Graph answers more. */
export interface DriveItem {
  readonly id: string;
  readonly name: string;
  readonly size?: number;
  readonly eTag?: string;
  readonly folder?: { readonly childCount: number };
  readonly file?: { readonly mimeType?: string };
  readonly createdDateTime?: string;
  readonly lastModifiedDateTime?: string;
  readonly webUrl?: string;
  readonly parentReference?: { readonly driveId?: string; readonly siteId?: string; readonly path?: string };
}

/** What an upload session answers: the item after the last fragment, else the ranges it still needs. */
type SessionAnswer = DriveItem | { readonly nextExpectedRanges?: unknown };

/** What an upload does when the name is taken. */
export type ConflictBehavior = 'fail' | 'replace' | 'rename';

/** Larger data goes through an upload session. */
export const SIMPLE_UPLOAD_MAX = 4 * 1024 * 1024;
/** A multiple of 320 KiB, as Graph requires, and under its 60 MiB fragment limit. */
export const UPLOAD_FRAGMENT = 16 * 320 * 1024;
const COPY_POLLS = 60;
const CONFLICT = '@microsoft.graph.conflictBehavior';

/** Files and folders of a drive, by path. Every body passes through memory, bounded by the client's `maxBytes`. */
export class GraphFiles {
  constructor(protected readonly c: GraphClient) {}

  public async children(drive: DriveRef, path: string, page: { top?: number; next?: string } = {}): Promise<GraphPage<DriveItem>> {
    const collection = drivePath(drive, path, '/children');
    const res = await this.c.json<{ value: DriveItem[]; '@odata.nextLink'?: string }>({
      method: 'GET',
      scopes: this.read(drive),
      ...(page.next ? { path: this.c.nextLink(page.next, collection) } : { path: collection, ...(page.top ? { query: { $top: top(page.top) } } : {}) }),
    });
    return { items: res.value, next: res['@odata.nextLink'] ?? null };
  }

  /** The item, or null when the path does not exist or is not visible to the user. */
  public async item(drive: DriveRef, path: string): Promise<DriveItem | null> {
    try {
      return await this.c.json<DriveItem>({ method: 'GET', path: drivePath(drive, path), scopes: this.read(drive) });
    } catch (err) {
      if (err instanceof GraphNotFound) return null;
      throw err;
    }
  }

  public async download(drive: DriveRef, path: string): Promise<Uint8Array> {
    const item = await this.item(drive, path);
    if (item === null) throw new GraphNotFound();
    // The size is asked first so that a file over the cap costs one small request, not a transfer cut off half way.
    if ((item.size ?? 0) > this.c.maxBytes) throw new GraphTooLarge(this.c.maxBytes);
    return (await this.c.send({ method: 'GET', path: drivePath(drive, path, '/content'), scopes: this.read(drive) })).body;
  }

  public async upload(drive: DriveRef, path: string, data: Uint8Array, conflict: ConflictBehavior = 'fail'): Promise<DriveItem> {
    // The client checks one request body; an upload session sends the data in fragments, so the total is checked here.
    if (data.byteLength > this.c.maxBytes) throw new GraphTooLarge(this.c.maxBytes);
    if (data.byteLength <= SIMPLE_UPLOAD_MAX) {
      // Graph may have stored the file before it answered 503 or 504: sent again, 'rename' stores a second one and 'fail' conflicts with it.
      const once = conflict !== 'replace';
      return this.c.json<DriveItem>({ method: 'PUT', path: itemPath(drive, path, '/content'), scopes: this.write(drive), query: { [CONFLICT]: conflict }, body: data, contentType: 'application/octet-stream', once });
    }
    const session = await this.c.json<{ uploadUrl: string }>({ method: 'POST', path: itemPath(drive, path, '/createUploadSession'), scopes: this.write(drive), json: { item: { [CONFLICT]: conflict } } });
    return this.uploadFragments(session.uploadUrl, data);
  }

  /** Creates one folder; its parent must exist, and a taken name is refused. */
  public async mkdir(drive: DriveRef, path: string): Promise<DriveItem> {
    const { parent, name } = parentAndName(path);
    return this.c.json<DriveItem>({ method: 'POST', path: drivePath(drive, parent, '/children'), scopes: this.write(drive), json: { name, folder: {}, [CONFLICT]: 'fail' } });
  }

  public async remove(drive: DriveRef, path: string): Promise<void> {
    await this.c.send({ method: 'DELETE', path: itemPath(drive, path), scopes: this.write(drive) });
  }

  /** Moves or renames inside one drive. */
  public async move(drive: DriveRef, from: string, to: string): Promise<DriveItem> {
    return this.c.json<DriveItem>({ method: 'PATCH', path: itemPath(drive, from), scopes: this.write(drive), json: target(drive, to) });
  }

  /** Copies inside one drive and waits until Graph reports the copy as completed. */
  public async copy(drive: DriveRef, from: string, to: string): Promise<void> {
    const res = await this.c.send({ method: 'POST', path: itemPath(drive, from, '/copy'), scopes: this.write(drive), json: target(drive, to) });
    const monitor = res.headers.location;
    if (!monitor) return;
    for (let i = 0; i < COPY_POLLS; i++) {
      const job = await this.c.json<(GraphErrorBody & { status?: string }) | undefined>({ method: 'GET', path: monitor, scopes: [], auth: false });
      if (job?.status === 'completed') return;
      if (job?.status === 'failed') throw new GraphError(500, errorCode(job) ?? 'copyFailed');
      await this.c.sleep(Math.min(1000 * (i + 1), 5000));
    }
    throw new GraphError(504, 'copyTimeout');
  }

  protected read(drive: DriveRef): readonly string[] {
    return drive.kind === 'me' ? GRAPH_SCOPES.filesRead : GRAPH_SCOPES.filesReadAll;
  }

  protected write(drive: DriveRef): readonly string[] {
    return drive.kind === 'me' ? GRAPH_SCOPES.filesWrite : GRAPH_SCOPES.filesWriteAll;
  }

  /** Sequential: Graph refuses parallel fragments of one session. Only the answer to the last fragment is the item. */
  protected async uploadFragments(uploadUrl: string, data: Uint8Array): Promise<DriveItem> {
    const size = data.byteLength;
    let start = 0;
    let answer: SessionAnswer | undefined;
    while (start < size) {
      const end = Math.min(start + UPLOAD_FRAGMENT, size);
      try {
        // The last fragment creates the file, so it is not sent again once Graph may have done so.
        answer = await this.session({ method: 'PUT', path: uploadUrl, body: data.subarray(start, end), headers: { 'content-range': `bytes ${start}-${end - 1}/${size}` }, once: end === size });
        start = end;
      } catch (err) {
        if (!(err instanceof GraphError) || err.details?.graph_status !== 416) throw err;
        // Graph has bytes of this fragment already, from a send that it answered 503 or 504.
        const state = await this.session({ method: 'GET', path: uploadUrl });
        const next = nextStart(state, size);
        // Only forward, so that this ends, and never past what was sent.
        if (next === undefined || next <= start || next > end) throw err;
        start = next;
      }
    }
    if (answer === undefined || !('id' in answer)) throw new GraphError(500, 'uploadIncomplete');
    return answer;
  }

  /** A request to the pre-authenticated URL of an upload session. */
  protected async session(r: Omit<GraphRequest, 'scopes' | 'auth'>): Promise<SessionAnswer | undefined> {
    const answer = await this.c.json<SessionAnswer | null | undefined>({ ...r, scopes: [], auth: false });
    if (answer === null || (answer !== undefined && typeof answer !== 'object')) throw new UnexpectedServerError('msgraph: Microsoft Graph answered an upload session with a body that is not an object');
    return answer;
  }
}

/** The first byte an upload session still needs; undefined when its answer names no range inside the file. */
function nextStart(state: SessionAnswer | undefined, size: number): number | undefined {
  const ranges: unknown = state !== undefined && 'nextExpectedRanges' in state ? state.nextExpectedRanges : undefined;
  const first: unknown = Array.isArray(ranges) ? ranges[0] : undefined;
  const range = typeof first === 'string' ? /^(\d{1,15})-(\d{1,15})?$/.exec(first) : null;
  if (range === null) return undefined;
  const start = Number(range[1]);
  const last = range[2] === undefined ? size - 1 : Number(range[2]);
  return start <= last && last < size ? start : undefined;
}

function top(n: number): string {
  return String(Math.min(Math.max(Math.trunc(n), 1), 999));
}

/** `drivePath` of a file or folder; refuses the drive root. */
function itemPath(drive: DriveRef, path: string, suffix?: string): string {
  parentAndName(path);
  return drivePath(drive, path, suffix);
}

/** The new name and parent of a moved or copied item. */
function target(drive: DriveRef, to: string): { name: string; parentReference: { path: string } } {
  const { parent, name } = parentAndName(to);
  return { name, parentReference: { path: parentReferencePath(drive, parent) } };
}
