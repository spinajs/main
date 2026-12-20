export declare function PersonalData(options: { readonly category: string }): PropertyDecorator;
export declare namespace PersonalData {
  function Model(options: { readonly erase?: string }): ClassDecorator;
}
export declare function DataSubject(): ClassDecorator;
export declare function registerPersonalData(model: unknown, column: string, options?: unknown): void;
