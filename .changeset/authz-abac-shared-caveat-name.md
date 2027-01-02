---
"@spinajs/authz-abac": patch
---

Policy ids that map to one caveat name (`x-1` and `x_1`) are kept apart in the policy IR: the first policy holds the caveat `abac_x_1`, and one with other targets or another `when` gets the caveat `abacid_<sha256 of its id>`. `spinajs authz:compile` and the policy hash change only for a domain whose configuration holds such ids; recompile a committed `authz.ir.json` there. Policy versions that are already stored keep their hash, and decision replay reads them as before: it takes stored policies that share a caveat name as unknown.
