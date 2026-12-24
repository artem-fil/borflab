# BORF Maze: API

Все ответы в PascalCase (как у остальных ручек), все маршруты под `RequireAuth`.
Сетка везде: `Grid` = 21 строка по 15 символов. Коды: `W` стена, `.` пол, `X` червоточина, `▢` заморозка, `◯` двойная скорость, `?` неясно (только в ответе скана).

## Маршруты
| Метод и путь | Тело / параметры | Ответ |
|---|---|---|
| `GET /api/mazes` | `scope=mine\|community`, `page`, `limit` (≤50), `random=1`, `exclude=<id>` | `{ Mazes: [Maze], Total }`. `community` = опубликованные чужие. |
| `GET /api/mazes/me` | | `{ Created, Published, LayoutsCleared, Gems, Unlocks: { Boost, Freeze } }` |
| `POST /api/mazes/scan` | multipart, поле `file` (или `image`), до 8 МБ | `{ Status: ok\|needs_review\|unreadable, Grid, Issues: [{ Row, Column, Reason }] }` |
| `POST /api/mazes` | `{ grid, title }` | 201 `{ Maze }`. 422 если рисунок не годится, 409 дубликат раскладки или лимит 200. |
| `PUT /api/mazes/:id` | `{ grid, title }` | `{ Maze }`. 404 не твой, 409 уже опубликован. |
| `POST /api/mazes/:id/publish` | | `{ Maze }`. 409 если не прошёл тест (или уже опубликован). |
| `POST /api/mazes/:id/sessions` | `{ monster_id, test }` | 201 `{ SessionId, Seed, Chasers[3], Unlocks }` |
| `POST /api/mazes/:id/sessions/:sid/finish` | `{ result, seconds, frames, moves:[{f,d}] }` | `{ Record, Rank, Total, Best, Score, MazeStatus, MazesCompleted, Seconds, Gems, TotalGems, LivesLost }` |
| `GET /api/mazes/:id/leaderboard?monster_id=` | | `{ Completed, Borfs, Rows:[{ Rank, Name, BorfologistId, AvatarUrl, Seconds, Me }] }` |

**Maze**: `Id, Reference, Title, Grid, Status (untested|ready|published), IsMine, CreatorName, CreatorBorfologistId, Created, Plays, Players, Difficulty (null|1..5), TypicalSeconds, Best {Seconds, Name, BorfologistId}, MyBest`.

**Chaser**: `MonsterId, Name, BorfologistId (ID владельца-человека), AvatarUrl, IdleUrl, WalkUrl, HitUrl`.

## Правила
- **Reference** = `<BORFOLOGIST ID без суффикса /I>_NNN`, например `PAA-00032-26_001`. Имён пользователей в базе нет, поэтому `CreatorName` равен BORFOLOGIST ID. Поменять формат: `mazeHandle` в `maze_db.go`.
- **Функции**: `◯` открывается при ≥3 созданных, `▢` при ≥6. Открытие касается только рисования: при сохранении закрытые символы молча заменяются на пол. Играть карту с функциями можно всем.
- **Дубликаты**: у одного автора нельзя две одинаковые раскладки (иначе открытие функций накручивается копиями).
- **Видимость**: чужие неопубликованные карты не видны (404).
- **Тест**: `test=true` только владельцу и только до публикации; такие забеги не попадают в Plays/Players/лидерборд/профиль. Успешный тест переводит `untested` в `ready`. Правка раскладки сбрасывает статус и удаляет тестовые забеги.
- **Охотники**: 3 случайных чужих монстра с готовыми спрайтами, по возможности от разных владельцев (если чужих мало, добираются твоими другими).
- **Сложность**: после 20 разных игроков (кроме автора) по доле успешных первых попыток: ≥80% → 1, ≥60% → 2, ≥40% → 3, ≥20% → 4, иначе 5.
- **Лидерборд**: лучший забег каждого BORF'а, сортировка по времени, при равенстве меньше поимок. Топ-3 плюс окно ±2 вокруг текущего BORF'а (или топ-10, если он в десятке или ещё не проходил).
- **Очки**: 10 за гем + `max(0, 3000 − секунды×10)` за пройденный лабиринт. Считает сервер.

## Проверка забега (анти-чит)
Сервер не верит присланным цифрам. Он переигрывает забег: тот же детерминированный движок (`maze_engine.go`, порт клиентского `mazeEngine.js`), сид из сессии, ввод игрока из `moves`. Результат, число кадров и время должны совпасть с присланными, иначе 400 `run could not be verified`. Дополнительно: сессия сгорает при первой попытке finish, симуляция не может быть длиннее реального времени сессии (+5 с), раскладка не должна меняться во время забега (409), не больше 50000 ходов.

**Важно:** `maze_engine.go` и `mazeEngine.js` обязаны совпадать побитово. После любой правки движка запусти `client/tools/gen_maze_vectors.mjs` и `go test`: тест `TestMazeReplayMatchesJS` сверяет траектории с JS.

## Тесты
```
cd server
go test -run 'Maze|Validate|Normalize|Clean' ./...                       # без БД (интеграционные пропускаются)
MAZE_TEST_DB='postgres://user:pass@host:5432/db?sslmode=disable' go test -run 'Maze|Validate|Normalize|Clean' ./...
```
Интеграционные тесты создают временную schema в указанной БД (нужен Postgres 13+) и удаляют её по окончании. Они проходят через настоящий роутер, JWT и SQL. Скан проверяется на заглушке OpenAI.
