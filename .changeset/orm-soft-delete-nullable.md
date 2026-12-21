---
"@spinajs/orm": minor
---

`@SoftDelete({ nullable: true })` takes a property typed `DateTime | null`, as `@DateTime({ nullable: true })` does. Without the option the union still throws at class definition, as before.
