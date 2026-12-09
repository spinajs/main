declare function Schedule(name: string): ClassDecorator;
declare function Job(): ClassDecorator;
declare function Event(): ClassDecorator;

@Schedule('a')
export class First {}

@Schedule('b')
export abstract class AbstractOne {}

export class Plain {}

@Event()
@Job()
export class Both {}

export function inner(): object {
  @Schedule('c')
  class Nested {}
  return Nested;
}
