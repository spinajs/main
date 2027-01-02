---
"@spinajs/authz-orm": patch
---

With `authz.orm.rls.session`, the row level security settings of a request are kept once they are computed, by the same rule as the rows and ancestors of a request: only a settled answer is shared, and statements that ask before that compute the settings each. In a rare case the old way never ended: a transaction was open on the connection the subject keys are read from, and beside its nested transaction a statement ran on another connection that gets the settings.
