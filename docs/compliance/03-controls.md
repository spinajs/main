# Controls

`CONTROL_MAP` says which controls each section is evidence for. It is data in `src/controls.ts`: a section id to a list of `{ framework, id, title }`.

| Section | SOC 2 | GDPR | ISO 27001 |
| --- | --- | --- | --- |
| `access-matrix` | CC6.1, CC6.3 | Art. 25, Art. 32 | A.5.15, A.5.18, A.8.3 |
| `entry-points` | CC6.1 | | A.8.3 |
| `data-map` | | Art. 30 | A.5.12, A.5.34 |
| `personal-reads` | CC7.2 | Art. 5(2), Art. 32 | A.8.15 |
| `deletions` | CC6.5 | Art. 17 | A.8.10 |
| `denials` | CC6.1, CC7.2 | | A.8.15, A.8.16 |
| `security` | CC6.2, CC7.2 | | A.5.17, A.8.5, A.8.15 |
| `integrity` | CC7.2 | | A.8.15 |

A log of who read which personal data is evidence of accountability (Art. 5(2)) and of security (Art. 32). It is not the record of processing activities of Art. 30 (purposes, categories, recipients): that is the data map.

`controlsOf(sectionId)` returns the list, empty for a section the map does not name (a custom `EvidenceSource`).

The bundle is evidence for these controls, collected from the application. It is not a certification and not an audit opinion: an auditor still decides whether a control is designed and operating well, and most controls also need evidence from outside the application (policies, HR, infrastructure).

## Writing a bundle

```ts
import { collectEvidence, writeEvidence } from '@spinajs/compliance';

const bundle = await collectEvidence(manifest, { from, to });
const { files } = await writeEvidence(bundle, './evidence');
```

`writeEvidence(bundle, dir)` creates `dir` and writes into it. `dir` must be missing or empty: a file left from an earlier bundle carries no window and would read as part of this one. Each file is created with the `wx` flag, so a file that appears meanwhile is never overwritten.

| File | Content |
| --- | --- |
| `<section>.json` | The section: `id`, `title`, `data`, `sources`. |
| `README.md` | The window, the two hashes, one row per section with its sources, controls and gaps, the notes, and the statement that it is not a certification. |
| `index.json` | `window`, `generatedAt`, `manifestHash`, `policyHash`, `files` (each file with its SHA-256) and `notes`. |

A section id names its file, so it must be lower-case letters, digits and dashes, and neither `index` nor a Windows device name (`con`, `nul`, `com1`...); two sections may not share an id. `writeEvidence` refuses any other id with `InvalidArgument` before it writes anything. `index.json` is written last, and its hashes let a reader check that no section file or README was changed after the bundle was written. Keep a copy of `index.json`, or its own hash, outside the folder you hand over.

### Gaps

The README's Gaps column lists the trails a section could not read (`<trail> unreadable`) and, for `integrity`, the trails that are not sealed, could not be verified, are `tampered`, or were verified only part of the way (`incomplete`: a seal whose key is not configured here); a verdict of another connection than the trail's own reads `<trail> on <connection> tampered`. A section with gaps is evidence for its controls only for the trails it could read. A section with gaps that holds no event and no verified trail is marked `no evidence` and claims no control: in a default app the built-in `security` trail is a `LogAuditStore` with no reader, so its row reads `no evidence | security unreadable` until the trail is moved to a table store.
