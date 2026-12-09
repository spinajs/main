import { HandleException } from '@spinajs/http';

// TODO(spinajs-4): error bodies are application/problem+json, see docs/http/11-error-handling.md
@HandleException(MyError)
export class MyController {
  // TODO(spinajs-4): error bodies are application/problem+json, see docs/http/11-error-handling.md
  @HandleException(OtherError)
  public get() {}

  // TODO(spinajs-4): error bodies are application/problem+json, see docs/http/11-error-handling.md
  @HandleException(AlreadyNoted)
  public post() {}
}
