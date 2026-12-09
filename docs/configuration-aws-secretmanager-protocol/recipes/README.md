# configuration-aws-secretmanager-protocol recipes

Task-first guides to reading configuration from AWS Secrets Manager and Parameter Store: setup, local runs and startup checks, and picking up rotated values. For config files, sources and schemas in general, see the [`@spinajs/configuration` docs](../../configuration/README.md).

| Recipe | Use it when |
| --- | --- |
| [Load secrets and settings from AWS into your config](01-load-secrets-and-settings.md) | Passwords, API keys or shared settings must come from AWS, not from files in the repository |
| [Run locally without AWS and fail fast in production](02-fallbacks-and-startup-check.md) | The app must start without AWS credentials in development, and stop when production cannot read a secret |
| [Pick up a rotated secret without a restart](03-pick-up-rotated-secrets.md) | A secret or parameter changed in AWS and the running process must use the new value |
