## Manifest diff

Result: non-breaking (4 changes)

`4f9f1f1e01dc` -> `eeeeeeeeeeee`

### routes

| Change | Id | Breaking | Detail |
| --- | --- | --- | --- |
| changed | `GET /users/:id` | no | response.nick property added |
| changed | `GET /users/list` | no | response[].nick property added |
| changed | `POST /users/create` | no | response\|UserDto.nick property added |

### schemas

| Change | Id | Breaking | Detail |
| --- | --- | --- | --- |
| changed | `spinajs/app-basic/UserDto` | no | schema changed |
