# OneDrive and SharePoint files

`client.files` is a `GraphFiles`: it lists, reads, downloads, uploads, copies, moves and deletes files and folders by path, in the user's own OneDrive or in any other drive the user can open. It sends through [`GraphClient`](01-client-and-throttling.md), so its retries, its 401 rule, `consent_required` and its [error classes](README.md#errors) apply to every call.

```ts sample
import type { Principal } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';
import { MsGraph } from '@spinajs/msgraph';
import type { DriveItem, DriveRef } from '@spinajs/msgraph';

export async function archiveReport(principal: Principal, libraryId: string, report: Uint8Array): Promise<string[]> {
  const { files } = (await DI.resolve(MsGraph)).forPrincipal(principal, { action: 'files.archive' });
  const library: DriveRef = { kind: 'drive', driveId: libraryId };

  if ((await files.item(library, 'Archive')) === null) await files.mkdir(library, 'Archive');
  await files.upload(library, 'Archive/Q1 2026.xlsx', report, 'rename');

  const names: string[] = [];
  let next: string | null | undefined;
  do {
    const page: { items: readonly DriveItem[]; next: string | null } = await files.children(library, 'Archive', next ? { next } : { top: 100 });
    names.push(...page.items.map((i) => i.name));
    next = page.next;
  } while (next);
  return names;
}
```

## Drives and scopes

| `DriveRef` | Drive | Reads ask for | Writes ask for |
| --- | --- | --- | --- |
| `{ kind: 'me' }` | the user's own OneDrive | `Files.Read` | `Files.ReadWrite` |
| `{ kind: 'drive', driveId }` | any drive by id; a SharePoint document library is a drive | `Files.Read.All` | `Files.ReadWrite.All` |

`driveId` must be a Graph id: 1 to 256 letters, digits and `! _ . , : @ = + -`, and not `.` or `..`. Anything else is `InvalidArgument` (400). `graphId(value, what)` is that check; it answers the id percent-encoded for a URL path, for your own Graph paths.

## Operations

| Method | Does | Note |
| --- | --- | --- |
| `children(drive, path, { top?, next? })` | one page of a folder: `{ items, next }` | `top` is 1 to 999 |
| `item(drive, path)` | the item, or `null` when it does not exist or is not visible to the user | |
| `download(drive, path)` | the content as `Uint8Array` | `GraphNotFound` (404) for a missing file |
| `upload(drive, path, data, conflict?)` | writes the file and answers the item | `conflict` is `fail` (default), `replace` or `rename` |
| `mkdir(drive, path)` | creates one folder | the parent must exist; a taken name is refused |
| `remove(drive, path)` | deletes a file, or a folder with everything in it; Graph moves them to the recycle bin | |
| `move(drive, from, to)` | moves and renames inside one drive | `to` is the full new path, name included |
| `copy(drive, from, to)` | copies inside one drive | waits for Graph, see [Copy](#copy) |

With `rename`, Graph chooses another name when the given one is taken: read it from the answered item. `move` and `copy` send no conflict behaviour, so Graph's own default applies to a taken name; for a copy that is to fail.

## Paths

A path is relative to the drive root, with `/` between names: `Reports/Q1 2026.xlsx`. Leading and trailing slashes are ignored; `''` and `/` are the root, which is a folder to list, to create in, and to move or copy into. `upload`, `mkdir`, `remove`, `move` and `copy` refuse the root as the item itself, source or new path, with `InvalidArgument` (400) before anything is sent. Pass names as the user sees them, not percent-encoded: every segment is encoded on its way into the URL, so `100% #1.txt` and even a folder called `%2e%2e` address exactly that name.

These paths are refused with `InvalidArgument` (400) before anything is sent, so a path never leaves its drive or turns into another Graph call:

- an empty, `.` or `..` segment (`a//b`, `a/../b`);
- a segment over 255 characters;
- a segment that is not well-formed Unicode (a lone surrogate);
- a segment with one of `\ * < > ? : |`, which no OneDrive or SharePoint name can hold. Graph reads `:` as the end of the path part of a URL.

`drivePath(drive, path, suffix?)` builds the same checked path for a Graph call this package does not cover, for example `drivePath(drive, path, '/versions')`.

## Uploads

| Size | Sent as |
| --- | --- |
| up to 4 MiB (`SIMPLE_UPLOAD_MAX`) | one `PUT` of the content |
| more | an upload session: fragments of 5 MiB (`UPLOAD_FRAGMENT`, 16 x 320 KiB), one after another |

The fragments go to the pre-authenticated URL that Graph answers for the session, on a SharePoint or OneDrive host, without the user's token. When a fragment before the last one fails for good, the upload rejects and the file is not created or replaced; Graph drops the unfinished session when it expires. An upload whose last fragment is not answered with the item ends in `GraphError` with `graph_code: 'uploadIncomplete'`.

### An upload that Graph may have finished

Graph can store the file and still answer 503 or 504, so the data is sent again only where that does no harm:

| Request | After 503 or 504 |
| --- | --- |
| one `PUT`, `replace` | sent again: the same content replaces itself |
| one `PUT`, `fail` or `rename` | not sent again: `fail` would conflict with the file it has just stored, `rename` would store a second one |
| a fragment before the last one | sent again. When Graph has those bytes already (416), the upload asks the session what it still needs and goes on from there |
| the last fragment | not sent again: it is the one that creates the file |

An upload request that gets no answer at all is not sent again either, `replace` included. The file may exist after each of these rejections:

| What happened | `upload()` rejects with |
| --- | --- |
| 503 or 504, not sent again | `GraphError`, `details.graph_status` 503 or 504 |
| 503 or 504 until the attempts ran out (`replace`) | `GraphThrottled` |
| a timeout | `GraphError`, `graph_code: 'timeout'`, `graph_status` 504 |
| a dropped connection | the `TypeError` of `fetch`, **not** a `GraphError` |

A caller that checks only for `GraphError` misses the last case, so treat any error of `upload()` that is not a clear refusal (`InvalidArgument`, `GraphTooLarge`, `GraphForbidden`, `graph_code: 'nameAlreadyExists'`) as "the file may exist". Read it with `item(drive, path)` before anything else: an item with the `size` of your data, changed just now, is most likely the upload. With `rename` the file may have another name, so look at `children()` of the folder. Upload again only when it is not there, or with `replace`.

429 is sent again for every upload: it says that Graph did not take the request.

## Copy

Graph copies in the background and answers with a monitor URL. `copy()` asks it, without a token, until the copy is `completed`: 60 times at most, 1 to 5 seconds apart, about five minutes in all. A failed copy is `GraphError` with Graph's own code, for example `graph_code: 'nameAlreadyExists'` for a taken name, or `copyFailed` when Graph names none; one that is not done by then is `copyTimeout`, and Graph may still finish it. If Graph answers no monitor URL, `copy()` returns at once.

## Paging

`next` is the link of the previous page, `null` after the last one. Pass it back unchanged, with the same drive and path: it is accepted only for the same folder. A link to another folder, another drive or any other Graph collection is `InvalidArgument` (400), because the user's token could read that too. `top` is ignored with `next`; the link carries its own page size.

## Size limit

Files are held in memory. `msgraph.files.maxBytes` (25 MiB by default) bounds a download and an upload; a larger one is `GraphTooLarge` and answers **413** `graph_too_large` with `details: { max_bytes }`:

- a download reads the item first and is refused by its `size`, before the content is asked for; the bytes are counted again while they arrive;
- an upload is refused before any request, upload sessions included.

Raising the limit raises the memory one request can take.
