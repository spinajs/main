import { InvalidArgument } from '@spinajs/exceptions';

import { graphId } from './ids.js';

/** The user's own OneDrive, or any drive by id (a SharePoint document library is a drive). */
export type DriveRef = { readonly kind: 'me' } | { readonly kind: 'drive'; readonly driveId: string };

/** Characters no OneDrive or SharePoint name can hold; ':' would also end the path part of `root:/path:/suffix`. */
const RESERVED = /[\\*<>?:|]/;

function driveRoot(drive: DriveRef): string {
  return drive.kind === 'me' ? '/me/drive' : `/drives/${graphId(drive.driveId, 'driveId')}`;
}

function isName(segment: string): boolean {
  return segment !== '' && segment !== '.' && segment !== '..' && segment.length <= 255 && !RESERVED.test(segment) && segment.isWellFormed();
}

/** One site or list name of a URL, percent-encoded; refuses what a drive path refuses in a segment, and a '/'. */
export function encodedSegment(name: string): string {
  if (!isName(name) || name.includes('/')) throw new InvalidArgument('msgraph: not a valid site or list name');
  return encodeURIComponent(name);
}

/** The segments of a drive path; refuses empty, '.' and '..' segments, so a path never leaves the drive root. */
function segmentsOf(path: string): string[] {
  let start = 0;
  let end = path.length;
  while (start < end && path.charAt(start) === '/') start++;
  while (end > start && path.charAt(end - 1) === '/') end--;
  if (start === end) return [];
  const parts = path.slice(start, end).split('/');
  if (!parts.every(isName)) throw new InvalidArgument('msgraph: not a valid drive path');
  return parts;
}

function encoded(segments: readonly string[]): string {
  return segments.map((s) => encodeURIComponent(s)).join('/');
}

/** `/me/drive/root:/a/b.txt:<suffix>`, or `/me/drive/root<suffix>` for the root. */
export function drivePath(drive: DriveRef, path: string, suffix = ''): string {
  const segments = segmentsOf(path);
  if (segments.length === 0) return `${driveRoot(drive)}/root${suffix}`;
  const item = `${driveRoot(drive)}/root:/${encoded(segments)}`;
  return suffix === '' ? item : `${item}:${suffix}`;
}

export function parentAndName(path: string): { parent: string; name: string } {
  const segments = segmentsOf(path);
  const name = segments.pop();
  if (name === undefined) throw new InvalidArgument('msgraph: the drive root has no name');
  return { parent: segments.join('/'), name };
}

/** `parentReference.path`, which Graph reads percent-encoded: `/drive/root:/a/b` (own drive) or `/drives/<id>/root:/a/b`. */
export function parentReferencePath(drive: DriveRef, parent: string): string {
  const root = drive.kind === 'me' ? '/drive' : driveRoot(drive);
  const segments = segmentsOf(parent);
  return segments.length === 0 ? `${root}/root:` : `${root}/root:/${encoded(segments)}`;
}
