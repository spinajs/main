# authz-verify recipes

Task-first guides to `@spinajs/authz-verify`: stating what an authorization policy must guarantee, checking it in CI, reading counterexamples, reviewing policy changes and guarding admin policy writes at run time.

| Recipe | Use it when |
| --- | --- |
| [Check what your policy guarantees](01-check-what-your-policy-guarantees.md) | A security rule must hold for every role, group and row, not only for the cases your tests cover |
| [Verify the policy in CI](02-verify-the-policy-in-ci.md) | Every pull request must keep the policy's guarantees and the committed `authz.ir.json` current |
| [Read a counterexample](03-read-a-counterexample.md) | An assertion failed and you must tell a policy bug from an assertion that is too strict |
| [Review a policy change before you deploy it](04-review-a-policy-change-before-deploying.md) | A pull request changes roles or policies and the reviewer must see who gains or loses access |
| [Refuse admin policy writes that break an assertion](05-refuse-admin-policy-writes.md) | Admins change ABAC policies at run time and the same rules must hold after each write |
