/** `Data` as `decodeSessionData` reads it: text or a parsed object. A Buffer walked as an object would decode to an empty session. */
export function sessionDataFromColumn(data: unknown): unknown {
  if (Buffer.isBuffer(data)) {
    return data.toString('utf8');
  }

  return data;
}
