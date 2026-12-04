---
"@spinajs/authz-testing": minor
---

`readScenario` refuses a tuple, shared or of one test, whose relation the scenario's policy does not define as a relation of the object's type (`org#auditor is not a relation of the policy, so the tuple would never be read`). The IR evaluator never read such a tuple, so a check that expected `false` over it passed without testing anything.
