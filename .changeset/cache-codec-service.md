---
"@spinajs/cache": minor
---

The conversion of cached values to bytes and back is the singleton service `CacheCodec`, injected into every named cache. The stored bytes and the values it refuses are the same as before.

**Breaking** for code written against an earlier build of `@spinajs/cache`: `encodeValue()` and `decodeValue()` are gone.

```ts
// before
const bytes = encodeValue(value);
const back = decodeValue<Row>(bytes);
// after, in a class made by the container
@Autoinject()
protected Codec: CacheCodec;

const bytes = this.Codec.encode(value);
const back = this.Codec.decode<Row>(bytes);
```
