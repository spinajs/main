# http-bot recipes

Task-by-task guides to `@spinajs/http-bot`: guarding a form with reCAPTCHA v3, a v2 challenge for low scores, and outages.

| Recipe | Use it when |
| --- | --- |
| [Protect a form with reCAPTCHA v3](01-protect-a-form-with-recaptcha-v3.md) | Bots post to an anonymous form and people should not see a puzzle |
| [Show a v2 challenge when the v3 score is low](02-fall-back-to-a-v2-challenge.md) | A real person with a low score should get a challenge instead of a refusal |
| [Choose what happens when reCAPTCHA is unreachable](03-handle-recaptcha-outages.md) | You decide per route between a 503 and letting requests through, and read the reason in the logs |
