export declare function Hydrator(h: unknown): ClassDecorator;
export declare class ArgHydrator { static readonly ReadsValue: boolean }
export declare class ValueHydrator extends ArgHydrator { static readonly ReadsValue: true }
