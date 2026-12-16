---
"@spinajs/compiler": minor
---

The build fills the manifest's `personalData` section from `@spinajs/privacy`: `@DataSubject`, `@PersonalData.Model` and `@PersonalData` on a model or a base class (also one of a dependency, read from its fragment; a data subject is only the marked class), and literal `registerDataSubject` and `registerPersonalData` calls, with the options stated as literals.
