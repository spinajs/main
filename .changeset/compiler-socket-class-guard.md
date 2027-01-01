---
"@spinajs/compiler": patch
---

The manifest records the class guards and middlewares of an abstract socket controller that declares no command or event of its own. A controller that extends it was listed with the guard of the class above it, or with none, and `spinajs doctor` could report its commands as unguarded (AUTHZ003). The server always enforced the right guard.
