---
'@spinajs/fs': patch
---

`fsService` checks every `fs.providers` entry against the options schema of the class DI builds for it, and `fsNative`, `fsTemp` and `fsReadOnly` have one: a bad or missing option fails the boot with `InvalidConfiguration` naming the entry, and an undeclared key is logged. The schema fills the defaults of `fsTemp`, so a custom cleanup strategy always gets `cleanupInterval` and `maxFileAge`, and `fsTemp` built in code needs `checkOptions(fsTemp, options)`.
