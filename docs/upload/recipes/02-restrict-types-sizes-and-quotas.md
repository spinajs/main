# Restrict file types, sizes and quotas

Accept only the formats your app can handle, give each user plan its own size limits, and refuse an upload that would take a user over their storage quota. Every check runs before the file is stored: types at create and on the first bytes of part 1, sizes at create, the quota in a hook.

## When to use

- A route feeds a parser or a viewer that must only see PDFs, images or CSV files.
- Free and paid users get different file sizes, numbers of parallel uploads or session lifetimes.
- Users have a storage quota that every upload route must respect.

## What you need

- Packages: `@spinajs/upload`, `@spinajs/http`, `@spinajs/validation`, `@spinajs/hooks`, `@spinajs/exceptions`
- A working upload controller; see [Accept large files with resumable uploads](01-resumable-uploads.md).

## Steps

1. Set the global ceiling in config. A controller can only tighten the configured limits, so the largest plan's values go here.

```ts
// config/upload.ts in your app
export default {
  upload: {
    limits: { maxFileSize: 2 * 1024 ** 3, maxOpenSessionsPerOwner: 10, sessionTtl: '24h' },
  },
};
```

2. Override `allowedTypes()` and `limitsFor()` on the controller, and register an `upload.create` hook for the quota. The hook runs for every controller and for direct `UploadService.create()` calls.

```ts sample
import { Injectable } from '@spinajs/di';
import { AuthenticationFailed, ResourceNotFound } from '@spinajs/exceptions';
import { BasePath } from '@spinajs/http';
import type { Request } from '@spinajs/http';
import { ActionHook } from '@spinajs/hooks';
import type { BeforeContext } from '@spinajs/hooks';
import type { AllowedTypes, UploadLimits, UploadSession } from '@spinajs/upload';
import { UploadController } from '@spinajs/upload/http';
import type { UploadAction } from '@spinajs/upload/http';

type Plan = 'free' | 'pro';

/** Your authentication layer. */
declare function signedInUser(req: Request): { id: string; plan: Plan } | undefined;

/** Your storage accounting: bytes the user may still store. */
declare function freeBytesOf(userId: string): Promise<number>;

const MiB = 1024 ** 2;

const PLAN_LIMITS: Record<Plan, Partial<UploadLimits>> = {
  free: { maxFileSize: 25 * MiB, maxOpenSessionsPerOwner: 2, sessionTtl: '2h' },
  pro: { maxFileSize: 2048 * MiB },
};

@BasePath('attachments/uploads')
export class AttachmentUploadsController extends UploadController {
  private userOf(req: Request) {
    const user = signedInUser(req);
    if (user === undefined) throw new AuthenticationFailed('sign in to upload');
    return user;
  }

  protected async ownerOf(req: Request): Promise<string | null> {
    return this.userOf(req).id;
  }

  protected async authorize(_action: UploadAction, req: Request, session?: UploadSession): Promise<void> {
    if (session && session.owner !== this.userOf(req).id) throw new ResourceNotFound('no such upload');
  }

  protected async limitsFor(req: Request): Promise<Partial<UploadLimits>> {
    return PLAN_LIMITS[this.userOf(req).plan];
  }

  protected async allowedTypes(_req: Request): Promise<AllowedTypes> {
    return ['application/pdf', 'image/png', 'image/jpeg', 'text/csv'];
  }
}

@Injectable(ActionHook)
export class StorageQuotaHook extends ActionHook<'upload.create'> {
  public readonly actions = ['upload.create'] as const;

  public async before(ctx: BeforeContext<'upload.create'>): Promise<void> {
    const owner = ctx.input.owner;
    if (owner === null) return;
    const free = await freeBytesOf(owner);
    if (ctx.input.size > free) ctx.refuse('storage.quota_exceeded', `${ctx.input.size} bytes do not fit in the ${free} bytes left`);
  }
}
```

3. Import the hook's module at boot, so `@Injectable(ActionHook)` registers it.

What the client gets for each refusal:

| Request | Answer |
| --- | --- |
| Create `report.exe` | `415` `upload.unsupported_type` (the name maps to a type outside `allowedTypes()`) |
| Create `notes.xyz123` | `400` `upload.unsupported_type` (no MIME type for the extension) |
| Part 1 of `invoice.pdf` whose bytes are a PNG | `415` `upload.content_mismatch` |
| Create 100 MiB on the free plan | `400` `upload.too_large` |
| A third open session on the free plan | `429` `upload.too_many_sessions` |
| Create over the quota | `403` `{ "code": "storage.quota_exceeded", "message": "..." }` |

## How it works

- **Types.** At create, `ContentTypeCheck` maps the file name's extension to the declared MIME type; the client's `Content-Type` is never used. While part 1 streams, its first `upload.detect.headBytes` bytes are captured and run through `file-type`. The detected type must match the declared one and be in `allowedTypes()`. See [Content checks and detectors](../08-content-checks-and-detectors.md).
- **Sizes.** `limitsFor()` merges with `upload.limits` per key: the smaller `maxFileSize`, `maxPartSize`, `maxParts` and `maxOpenSessionsPerOwner`, the larger `minPartSize`, the shorter `sessionTtl`. See [Limits](../06-limits.md).
- **Quota.** `upload.create` runs inside `UploadService.create()`, after the limits and the owner's open-session count and before the insert. `ctx.refuse()` stops the create with `ActionRefused`, which the controller answers `403 { code, message }`. See [Service and hooks](../05-service-and-hooks.md#hook-actions).

## Variations

- **A format `file-type` does not know.** Register a `ContentDetector` with `@Injectable(ContentDetector)`; it sees the head of part 1 before the built-in detection. See the DXF detector in [Content checks and detectors](../08-content-checks-and-detectors.md#contentdetector-custom-implementation).
- **Plain-text formats.** Text has no signature, so nothing is detected. A declared type is then accepted only when it is in `upload.detect.allowUndetected` (default `['text/plain', 'text/csv']`). To accept `.md` files, add `text/markdown` there; the list you set replaces the default.
- **Names without a known extension.** Return `true` from `allowUnknownType()`; the detected type then decides alone.
- **Stamp data from the hook.** `metadata` is the hook's one mutable key: `ctx.input.metadata = { ...ctx.input.metadata, quotaCheckedAt: new Date().toISOString() }`.
- **A smaller part size for slow clients.** Return `partSize` from `limitsFor()`; it is used as given, then clamped into `minPartSize`..`maxPartSize`.

## Pitfalls

- **A limit in `limitsFor()` above the configured one has no effect.** Raise `upload.limits` instead and tighten per controller.
- **`sessionTtl: '0s'` from `limitsFor()`** is server misconfiguration: it throws `InvalidOption`, answered `500` `upload.internal`.
- **Legacy Office files fail the content check.** `.doc` and `.xls` are detected as `application/x-cfb` and refused as `upload.content_mismatch`; accept them with a detector of your own.
- **Detection is not a malware scan.** It tells the format only. Scan the file once it is complete; see [Attach and process a file once its upload completes](03-act-on-completed-uploads.md).
- **The open-session cap is soft on Postgres and MySQL** for an owner's first concurrent creates. See [Limits](../06-limits.md#important-behaviour).
- **Use your own namespace for hook codes** (`storage.quota_exceeded`), so clients can tell them from `upload.*` codes.

## See also

- [Limits](../06-limits.md)
- [Content checks and detectors](../08-content-checks-and-detectors.md)
- [Service and hooks](../05-service-and-hooks.md)
- [Writing a hook](../../hooks/01-writing-a-hook.md)
