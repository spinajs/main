# Rules of a reviewer file

## Format

This example shows the format. The binding text of an HTTP rule is in the HTTP file.

```md
### HTTP-BODY-01 (block): a body value enters an action through `@Body()` and is checked before the action uses it

**Why:** TypeScript types are gone at run time. Without a check the action works with whatever the client sent.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| DTO class with `@Schema` | several fields, or limits that must hold in every application | |
| DTO class with JSDoc limits | an application that runs with a manifest | a shipped package: without a manifest nothing is checked |
| plain `@Body() name: string` | a value for which the type and the default limit of 512 characters are enough | a value that needs a format, a pattern or a fixed list |

**Find:** for every new or changed action, follow each value that comes from the body back to its argument. See which option it
uses. Then look at what the action, and the service it calls, do with the value, and where the code runs: application or package.
**Break:**
- no option is used: an interface, `object` or `any` in code that can run without a manifest;
- the option does not fit, by the table;
- a field is used but the schema does not name or limit it.
**Not a break:** another option than the one you would take, when it fits. Files and form fields, see HTTP-UPLOAD-01.
**Lint covers:** `no-raw-request` reports `@Req()` in an action.
**Source:** `using-http` skill, table; `docs/http/04-route-arguments.md`, "Validation and conversion" and "Validation from the
manifest".

    // bad, in a package: an interface leaves no schema at run time
    @Post('/')
    public async create(@Body() body: ICreateTeam) {
      return new Ok(await this.Teams.createTeam(body));
    }

    // good: the limits hold in every application
    @Schema({
      type: 'object',
      additionalProperties: false,
      required: ['name'],
      properties: { name: { type: 'string', minLength: 1, maxLength: 128 } },
    })
    export class CreateTeamBody {
      public name: string;

      constructor(data: Record<string, unknown>) {
        Object.assign(this, data);
      }
    }

    @Post('/')
    public async create(@Body() body: CreateTeamBody) {
      return new Ok(await this.Teams.createTeam(body));
    }
```

| Part | What it must give |
| --- | --- |
| Id | `<AREA>-<FEATURE>-<number>`. Never used again for another rule, also after the rule is deleted |
| Title | the correct state in one sentence, so that a finding can quote it |
| Why | what goes wrong for a real user of the code. No answer: no rule |
| Choices | the options the package offers for this job, and when each fits. Leave it out when there is only one way |
| Find | the steps to take: which code to open, what to follow, what to compare. "Check that validation is correct" is not a step |
| Break | forms that can be seen in code |
| Not a break | real exceptions, and code that only looks like a break. Leave it out when there is none |
| Lint covers | the tool and the part it catches. Leave it out when there is none |
| Source | file and heading. Line numbers go stale |
| Examples | short. Take the bad one from the repository when there is one |

## Several right ways

Packages often offer more than one way to do a job. That is a **choice**, not a disagreement between sources, and not a question
to the owner. Write down every option the package offers, and give the reviewer the context to judge:

- **Fits / does not fit** is about facts that can be seen: what the value is used for, who can call it, application or shipped
  package, one process or several, data size, which configuration is on.
- Say what the reviewer must look at to know the context. Put it in **Find**.
- State what goes wrong when the option does not fit. An option without such a case is right everywhere.
- The reviewer reports a wrong fit, with the fact that makes it wrong. It does not report a taste for another option.
- When the PR does not show the context, the reviewer writes what it could not see, and reports no break.

## Which rules to keep

Keep a rule when all four are true:

1. **Two reviewers would agree.** They look at the same code and give the same answer.
2. **The proof is in the code.** A reviewer can name the file, the line and what goes wrong.
3. **Somebody hits it with ordinary data.** A case that only a constructed input shows is a documented limit.
4. **It has a source.** "Rule sources" in `PROFILE.md` lists them in order; the first one wins.

Code shows what a feature does. It does not show that a habit is allowed: "other packages do it too" is neither a source nor
an exception.

When two sources contradict each other (one forbids what the other tells to do), or only a habit in the code supports the rule,
leave the rule out and put it in the report as a question to the owner. After the answer, add the decision to `PROFILE.md`,
add the rule, and report which source is wrong.

Leave out:

- formatting, naming taste, and "consider" advice;
- general advice that holds for any TypeScript project;
- an explanation of how a feature works inside: link the docs page;
- a rule of another area: name its id.

## Severity

| Severity | When | Effect |
| --- | --- | --- |
| `block` | wrong result, lost or leaked data, missing access check or validation, crash, a broken architecture rule, own code for something the framework has | the area ends with **block** |
| `fix` | it works, but breaks a written rule with a smaller effect | reported, does not block alone |

There is no third level. What is not worth a fix is not worth a rule.
