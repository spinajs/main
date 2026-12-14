# authz-ir recipes

Task-first guides to the policy IR: compiling and reading an app's whole policy, checking and explaining decisions against it without a database, describing your own model in it, and moving it to and from OpenFGA.

| Recipe | Use it when |
| --- | --- |
| [Compile your app's policy and inspect it](01-compile-and-inspect-your-policy.md) | You want one file that shows which relation grants each permission, or CI must catch a policy change |
| [Check and explain a decision against the IR](02-check-and-explain-a-decision.md) | A test or a design session must show what a policy allows, why, and to whom |
| [Make your own model visible to analysis](03-describe-your-own-model.md) | A custom model shows up as opaque in `authz:compile` and the verifier cannot see its rules |
| [Move a policy to and from OpenFGA](04-move-a-policy-to-and-from-openfga.md) | You review the policy with OpenFGA tools or start a ReBAC config from an OpenFGA model |
