---
"create-spinajs": minor
---

`create-spinajs` gains its bin: it asks for every value no flag gave (directory, template, database, package manager, install, git) when it runs in a terminal outside CI, scaffolds the app, installs the dependencies with the chosen package manager, creates a git repository with an initial commit, and prints the next steps. `--yes`, `CI` or no terminal take the defaults without a question. Exit codes: 0 created, 1 failure, 2 usage error, 130 cancelled at a question.
