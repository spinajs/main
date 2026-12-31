// A tag is URI-encoded in its version key and in the tag list of an entry, so the read script, which splits that list
// on ',', builds the same key text as versionKey().
export const entryKey = (prefix: string, key: string): string => `${prefix}e:${key}`;
export const versionKeyPrefix = (prefix: string): string => `${prefix}v:`;
export const versionKey = (prefix: string, tag: string): string => `${versionKeyPrefix(prefix)}${encodeURIComponent(tag)}`;
export const bumpChannel = (prefix: string): string => `${prefix}bumps`;
export const messageChannel = (prefix: string): string => `${prefix}messages`;
