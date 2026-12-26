---
"@spinajs/di": major
"@spinajs/configuration": major
"@spinajs/configuration-common": major
"@spinajs/email": major
---

Exports that nothing used, or that did the work of another one, are removed.

Migration:

- `uniqBy(array, comparator)` of `@spinajs/di` becomes `uniqueBy(array, key)` of `@spinajs/util`, or `_.uniqWith(array, comparator)` of lodash when two items cannot be compared by a key.
- `ContainerCache.addIfNotExists(key, instance)` of `@spinajs/di` is gone: register the instance with `container.register(instance).asValue(key)`.
- `ContainerCache.getOrCreate()` of `@spinajs/di` has no `isSingleton` argument: remove the fourth argument from the call. For a new instance each time, call the factory yourself.
- `merge(to, from)` of `@spinajs/configuration` becomes `mergeConfig(to, from, 'concat')`. `mergeConfig` keeps equal array items, where `merge` removed duplicates, and appends a value that is not an array to an array, where `merge` replaced the array.
- `mergeArrays` of `@spinajs/configuration`, a customizer for `_.mergeWith`: call `mergeConfig(target, source, 'concat')` instead of `_.mergeWith(target, source, mergeArrays)`.
- `IFrameworkVersion` of `@spinajs/configuration-common`: declare the two fields in your own code.
- `watchFileChanges` of `ConfigurationOptions`: remove it, nothing read it.
- `BlackHoleEmailTransport` of `@spinajs/email` becomes `BlackHoleEmailSender`, also as text in `email.connections[].service`. The compiler does not find the text in a configuration: the old name fails the start with `Service BlackHoleEmailTransport is not registered in DI container`. `BlackHoleEmailSender` also writes one info line for each mail.
