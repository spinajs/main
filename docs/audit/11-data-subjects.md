# Data subjects

An event's `subject` is the row or thing it happened to; its `dataSubject` is the **person** that row is about. An update of order 7 has the subject `{ type: 'orders', id: '7' }`; when order 7 belongs to user 42, its data subject is `'users:42'`. The two are kept apart so that everything recorded about one person can be found, and erased, whichever rows it touched.

`dataSubject` is a string of at most 255 characters (`AUDIT_WIDTHS.data_subject`), by convention `<subject type>:<id>`. A producer may set it on the input; `record()` refuses an empty or longer one with `AuditConfigError`.

## The resolver port

A producer such as the ORM history observer knows the row it wrote, not the person behind it. When an input carries no `dataSubject`, the service asks every registered `DataSubjectResolver`, in registration order, and stamps the first answer that is not `undefined` or empty, cut to 255 characters. Without a resolver, or when none answers, the event has no data subject.

```ts sample
import { DataSubjectResolver } from '@spinajs/audit';
import type { AuditInput } from '@spinajs/audit';
import { Injectable } from '@spinajs/di';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

@Injectable(DataSubjectResolver)
export class OrderOwner extends DataSubjectResolver {
  of(input: AuditInput): string | undefined {
    const after: unknown = input.data?.after;
    const user: unknown = isRecord(after) ? after.UserId : undefined;
    return input.subject?.type === 'orders' && (typeof user === 'number' || typeof user === 'string') ? `users:${String(user)}` : undefined;
  }
}
```

`@spinajs/privacy/audit` registers a resolver built from the `@DataSubject` and `@PersonalData` marks of the models; write your own only for events no model describes.

What a resolver must know:

- **It sees the payload before masking.** The input it gets is the producer's, so a column the trail masks or hashes is still readable to it; the stored event is masked as usual.
- **Its answer is stored as is** unless the trail hashes, masks or omits `dataSubject`; never derive it from a field the trail masks. The built-in `security` trail hashes it (`SECURITY_HASH_PATHS`).
- **It runs in the write path.** It is called once for every input without a data subject, inside a transactional write too, and synchronously: keep it to a look at the input, with no query and no I/O. It must not throw for a subject type it does not know; a throw fails the `record()` call.
- **It sees only what the producer captured.** A history spec in columns mode, or one that `exclude`s or `mask`s the foreign key that names the person, leaves the key out of `data.before`/`data.after`, and the resolver cannot find it.
- **A value a producer set wins.** The resolver is not asked for an input that names its own `dataSubject`.

## Kept after an erasure

`dataSubject` is a sealed field ([Integrity and verification](07-integrity-and-verification.md)): an erasure blanks the payload and keeps the string, as it keeps `subject` and `actor`. Choose data-subject keys that are not themselves personal data you must erase, such as surrogate ids.
