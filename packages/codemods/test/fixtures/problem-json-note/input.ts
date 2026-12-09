import { HandleException } from '@spinajs/http';

@HandleException(MyError)
export class MyController {
  @HandleException(OtherError)
  public get() {}

  // TODO(spinajs-4): error bodies are application/problem+json, see docs/http/11-error-handling.md
  @HandleException(AlreadyNoted)
  public post() {}
}
