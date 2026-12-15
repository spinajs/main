---
"@spinajs/manifest": minor
"@spinajs/compiler-api": minor
"@spinajs/compiler": patch
---

The manifest has a `personalData` section (`PersonalDataEntry`): the data subjects, personal models and personal columns `@spinajs/privacy` declares, by `ModelEntry.id`, with the options the source states as literals (`subjectType`, `category`, `erase`, `retention`, `retentionFrom`, `purpose`; `erasedValue` as `unique` or `constant`, never the value). `mergeFragments` lists the dependencies' entries first, then the app's. A fragment omits the section when its package declares no personal data, so a manifest without it is unchanged and `manifestVersion` stays 2. `SECTIONS` of `@spinajs/compiler-api` lists `personalData` as a list section plugins may write; the compiler writes it empty until its extractor lands.
