---
"@spinajs/privacy": minor
---

New package `@spinajs/privacy`, personal data of ORM models: `@PersonalData` marks a personal column (category, erased value, retention, purpose), `@PersonalData.Model` says whether erasure blanks or deletes a model's rows, `@DataSubject` marks the model whose rows are people, and `registerPersonalData` / `registerDataSubject` mark models of other packages. `PersonalDataRegistry` resolves the marks against the ORM's model descriptors and refuses, with `PrivacyConfigError`, a column the table lacks, a constant erased value on a unique column, a `NOT NULL` column erased to `null` and a retention without a column to count from (`@CreatedAt` by default).
