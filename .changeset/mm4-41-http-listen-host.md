---
"@spinajs/http": minor
---

From the 3.x merge-up (#943): Breaking: `http.host` selects the listen address and `http.port` takes a pipe or socket path and is validated, so a socket name without `/` or `\` (`port: 'app.sock'`) is refused at boot and an `http.host` that was ignored before now takes effect.
