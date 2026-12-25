# `@spinajs/compliance`

Generates compliance evidence from what the app already records: the manifest (who can access what, which entry points exist, which personal data the app holds), the decision log and the audit log (what was accessed, what was denied, what was deleted when). The output is an evidence bundle: a set of sections, each with its data and the sources it came from. It is evidence for SOC 2, GDPR and ISO 27001 controls, not a certification.

## Quick start

```ts
import { collectEvidence } from '@spinajs/compliance';
import { readManifest } from '@spinajs/manifest';

const manifest = await readManifest('.spinajs/manifest.json');
const bundle = await collectEvidence(manifest, { from: new Date('2026-10-01'), to: new Date('2026-12-31') });

for (const section of bundle.sections) console.log(section.id, section.title);
for (const note of bundle.notes) console.log('missing:', note);
```

From the command line: `spinajs compliance:evidence --from 2026-10-01 --to 2026-12-31 --out ./evidence` ([04-cli.md](04-cli.md)); `writeEvidence(bundle, dir)` writes the same files from code.

Importing the package registers the sections below. `collectEvidence` asks every registered `EvidenceSource`, in id order; a source whose input the manifest lacks adds a note instead of its section, and the bundle is still produced.

## Sections

| Id | What it holds | Input |
| --- | --- | --- |
| `access-matrix` | Per role and permission: `always`, `conditional` or `never`; and what every principal holds whatever its roles. | `authz.ir` of the manifest, through `permissionMatrix` of `@spinajs/authz-verify` |
| `entry-points` | Every route, socket command and event, queue handler, schedule and CLI command, with its access; `public` and `anonymous` flag the routes and socket handlers open to any caller. | `authz.entryPoints` of the manifest |
| `data-map` | Data subjects, personal models and columns, erasure and retention: `dataMap(manifest)`. | `personalData` of the manifest |
| `personal-reads` | `read` events of the window by subject type and actor type, and the 100 oldest. | audit log |
| `deletions` | Row deletes per subject type, and every erasure record with its time and actor. | audit log |
| `denials` | The decision log's summary of the window and its first 100 denied decisions. | decision log |
| `security` | `security` events by action and outcome. | audit log |
| `integrity` | `verifyEach()` of every sealed trail, on every connection that holds its table. | audit log |

## Pages

| Page | What it covers |
| --- | --- |
| [The evidence bundle](01-evidence-bundle.md) | The bundle, the window, notes, the three manifest sections, adding a source. |
| [Activity sections](02-activity-sections.md) | The audit and decision log sections, tenant scope, unreadable trails. |
| [Controls](03-controls.md) | The SOC 2, GDPR and ISO 27001 controls per section, and the files `writeEvidence` writes. |
| [`spinajs compliance:evidence`](04-cli.md) | The command, its options, tenant scope and exit code. |

## Scope

The manifest sections need no database and no tenant scope: they read only the manifest file. The activity sections read the logs of every tenant by default (`scope: 'all'`); inside one tenant pass `{ scope: 'current' }`. A manifest built without `spinajs authz:compile` has no policy IR and therefore no `access-matrix` section.

## Related

- [`@spinajs/manifest`](../manifest/README.md): the manifest; [Recorded facts](../manifest/07-recorded-facts.md) covers its `authz` and `personalData` sections, and `dataMap`.
- [`@spinajs/authz-verify`](../authz-verify/README.md): the permission matrix.
