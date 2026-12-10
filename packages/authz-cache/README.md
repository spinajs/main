# `@spinajs/authz-cache`

An authz `ChangeBus` on the tag bus of `@spinajs/cache`: a role, grant or policy change made on one process drops the
cached decisions of every process the tag bus reaches. With `@spinajs/cache-orm` that is the tag log in the
application's own database.

Documentation: [docs/authz-cache](../../docs/authz-cache/README.md).
