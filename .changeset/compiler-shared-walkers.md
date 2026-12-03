---
"@spinajs/compiler": patch
---

The compiler walks base classes, the classes of a file and inherited routes and socket handlers through one helper each. A class's chain follows its `extends` clause only, as before, never the bases of an interface merged into the class. No output changes; the quoted option keys the build now reads are the change of `compiler-one-helper-per-job`.
