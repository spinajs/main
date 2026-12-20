# The evidence bundle

`collectEvidence(manifest, window)` returns an `EvidenceBundle`:

```ts
interface EvidenceBundle {
  window: { from: Date; to: Date };
  generatedAt: string;      // ISO time of the call
  manifestHash: string;     // manifest.hash
  policyHash?: string;      // manifest.authz.policyHash, when the manifest carries a policy IR
  sections: EvidenceSection[];
  notes: string[];          // one per section that could not be collected, saying why
}

interface EvidenceSection<T = unknown> {
  id: string;
  title: string;
  data: T;
  sources: ('manifest' | 'decision-log' | 'audit-log')[];
}
```

The two hashes tie the bundle to one build and one policy: an auditor can compare them with the manifest and the `authz.ir.json` that were deployed. A window whose `from` is after its `to`, or a date that is not valid, is refused with `InvalidArgument`. The manifest sections describe the build, not the window; the activity sections of the audit and decision logs read the window.

## `access-matrix`

The manifest's `authz.ir` is the canonical policy IR `spinajs build` copied from `authz.ir.json`. The section rates every role of `principal.roles` against every permission with `accessOf(permissionMatrix(ir), 'role:<role>', permission)`:

```json
{
  "roles": ["accountant", "clerk"],
  "permissions": ["invoice:approve", "invoice:read"],
  "cells": {
    "accountant": { "invoice:approve": "always", "invoice:read": "always" },
    "clerk": { "invoice:approve": "never", "invoice:read": "always" }
  },
  "everyone": {},
  "opaque": {}
}
```

`always`: the role grants the permission over an unconditional path. `conditional`: only under a condition, or through a part the analysis cannot see. `everyone` lists, per permission, what any principal holds whatever its roles (an `anyone` term, or an opaque part that may grant it). `opaque` lists, per permission, the parts the analysis cannot see (a model, a combinator or a condition function the IR only names): they are why a cell is `conditional`. A manifest without `authz.ir` omits the section with a note; an `authz.ir` that is not a valid policy IR, at any depth, throws `InvalidArgument`, since the build never writes one.

## `entry-points`

One row per entry point of `authz.entryPoints`, sorted by kind and id:

```json
{ "kind": "route", "id": "GET /health", "access": [[{ "type": "Public", "options": ["load balancer probe"] }]], "public": true, "anonymous": true, "source": { "file": "src/health.ts", "line": 12, "col": 3, "package": "app" } }
```

`access` is the manifest's `PolicyRef[][]`: OR between groups, AND inside. `public` and `anonymous` apply to routes and socket commands and events only: schedules, queue handlers and CLI commands take no outside caller, so they are never flagged, even with an empty `access`. `public` is set when some group requires nothing (only `Public` or `AllowAnonymous`) or the entry point declares no access at all, as `isOpenAccess` of `@spinajs/manifest` reads it: an empty group is ignored, since the route builder drops it. `anonymous` is set when a caller without a principal reaches the handler or an access policy that lets it in (`allowAnonymous`). The section is omitted when the manifest has no `authz` section.

## `data-map`

`dataMap(manifest)` of `@spinajs/manifest`, unchanged: the data subjects, the personal models with their columns, categories, erasure and retention. The section is omitted when the manifest has no `personalData` section, that is, when no package declares personal data.

## Adding a source

A section is an `EvidenceSource` registered in the container:

```ts
import { Injectable } from '@spinajs/di';
import { EvidenceSource } from '@spinajs/compliance';
import type { EvidenceSection, EvidenceWindow } from '@spinajs/compliance';
import type { Manifest } from '@spinajs/manifest';

@Injectable(EvidenceSource)
export class BackupSource extends EvidenceSource {
  public readonly id = 'backups';
  public readonly missing = 'no backup report was found';

  public async collect(manifest: Manifest, window: EvidenceWindow): Promise<EvidenceSection | undefined> {
    const runs = await readBackupRuns(window);
    return runs === undefined ? undefined : { id: this.id, title: 'Backups', data: runs, sources: ['audit-log'] };
  }
}
```

Returning `undefined` adds `<id>: <missing>` to the bundle's notes. A source that throws fails the bundle: evidence with a silent gap is worse than none.
