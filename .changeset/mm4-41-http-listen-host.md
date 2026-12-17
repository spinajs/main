---
"@spinajs/http": minor
---

From the 3.x merge-up (#943): `http.host` selects the listen address; `http.port` takes a pipe or socket path; the port is validated. Breaking: a socket name without `/` or `\` (`port: 'app.sock'`) is refused at boot, and an `http.host` that was ignored before now takes effect.
