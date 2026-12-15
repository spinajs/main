---
"@spinajs/compiler": minor
---

The build fills the manifest's `personalData` section from `@spinajs/privacy`: `@DataSubject`, `@PersonalData.Model` and `@PersonalData` on a model or a base class (also one of a dependency, read from its fragment), and literal `registerDataSubject` and `registerPersonalData` calls, with the options stated as literals. A `Model` decorator that resolves to another package than `@spinajs/orm` (such as `@PersonalData.Model`) no longer makes a class a model.
