---
"@spinajs/configuration-aws-secretmanager-protocol": patch
---

`aws.secretsManager` and `aws.parameterStore` are checked by schemas (`AWS_SECRETS_MANAGER_CONFIGURATION_SCHEMA`, `AWS_PARAMETER_STORE_CONFIGURATION_SCHEMA`): a `cacheTtl` that is not a number fails the boot, and the package config ships the `300000` default. `DEFAULT_CACHE_TTL` is removed: read `.properties.cacheTtl.default` of either schema.
