declare module '@json2csv/node' {
    import { Transform } from 'stream';

    export class AsyncParser {
        constructor(options: any);
        public parse(input: any): Transform & { promise(): Promise<string> };
    }

}
