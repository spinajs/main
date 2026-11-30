---
'@spinajs/configuration': minor
---

Branch folders: `branches/<kind>/<id>/` in an app config dir holds the config files of the configuration branch `<kind>:<id>`. The shared file search no longer reads `branches/` of an app config dir: an application that keeps shared config files there moves them.
