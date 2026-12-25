export type Json = Record<string, unknown>;

export const isJson = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

export const list = (value: unknown): unknown[] => (Array.isArray(value) ? (value as unknown[]) : []);

// `{ $data }` stands for a value in the keywords that take one: `DataValidator` builds Ajv with `$data: true`.
export const isDataRef = (value: unknown): value is { $data: string } => isJson(value) && typeof value.$data === 'string' && Object.keys(value).length === 1;

/** Whether `pattern` compiles as Ajv compiles it, with the `u` flag. */
export function validPattern(pattern: string): boolean {
  try {
    return new RegExp(pattern, 'u') instanceof RegExp;
  } catch {
    return false;
  }
}

/** The key a segment of a JSON pointer names. */
export const unescapePointer = (segment: string): string => segment.replace(/~1/g, '/').replace(/~0/g, '~');
