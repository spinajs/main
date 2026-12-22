/** Type guard for a value that has a method called `name`; `T` names the interface that method belongs to. */
export const hasMethod =
  <T>(name: keyof T & string) =>
  (value: unknown): value is T =>
    typeof (value as Partial<Record<string, unknown>> | null)?.[name] === 'function';
