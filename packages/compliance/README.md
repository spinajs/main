# `@spinajs/compliance`

Generates compliance evidence (SOC 2, GDPR, ISO 27001) from the manifest: who can access what (the permission matrix of
the policy IR), every entry point with its access, and the personal data map.

```ts
import { collectEvidence } from '@spinajs/compliance';
import { readManifest } from '@spinajs/manifest';

const bundle = await collectEvidence(await readManifest('.spinajs/manifest.json'), { from, to });
```

- `collectEvidence` asks every registered `EvidenceSource` (`@Injectable(EvidenceSource)`) in id order and copies
  `manifest.hash` and `authz.policyHash` into the bundle.
- Sections from the manifest: `access-matrix`, `entry-points`, `data-map`. From the audit log (optional peer
  `@spinajs/audit`) and the decision log: `personal-reads`, `deletions`, `denials`, `security`, `integrity`, read
  across tenants unless `{ scope: 'current' }` is passed. A section whose input the manifest lacks is left out and the
  bundle carries a note saying why.

Full documentation: [`docs/compliance`](../../docs/compliance/README.md).
