declare module '@json2csv/node' {
    import { Transform as StreamTransform, TransformOptions } from 'stream';

    export class AsyncParser {
        constructor(options: any);
        public parse(input: any): StreamTransform & { promise(): Promise<string> };
    }

    export class Transform extends StreamTransform {
        constructor(options: Record<string, unknown>, transformOptions?: TransformOptions);
    }
}
