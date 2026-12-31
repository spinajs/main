/**
 * The text to hand `Model.create()` for a `@Json()` column: create() reads a string input as JSON text, so a
 * JSON string value must arrive serialized. Static `Model.update()` serializes through the converter itself.
 */
export function jsonColumn(value: unknown): string | null {
  return value === null || value === undefined ? null : JSON.stringify(value);
}
