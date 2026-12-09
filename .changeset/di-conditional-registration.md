---
'@spinajs/di': minor
---

A registration can carry a condition (`as(Base, { when })`, `@Injectable(Base, { when })`), and `Array.ofType(Base).for(context)` / `Array.chainOf(Base).for(context)` resolve only the registrations whose condition is unset or answers true for the context, without building the others; plain lists are unchanged.
