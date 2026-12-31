---
"@spinajs/client": patch
---

`@spinajs/client/formats` exports its deep equality under one name, `jsonEqual`; the second name `ajvEqual` is gone. Run `spinajs generate:client` with this update: a `client.zod.ts` generated before may import `ajvEqual`.
