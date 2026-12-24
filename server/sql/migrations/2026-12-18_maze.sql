-- BORF Maze: лабиринты, сессии забегов и сами забеги.
-- Применять один раз: psql -d <db> -f sql/migrations/2026-12-18_maze.sql
-- Идемпотентно (IF NOT EXISTS), можно гонять повторно.

CREATE TABLE IF NOT EXISTS mazes (
    id           SERIAL PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(privy_id) ON DELETE CASCADE,
    seq          INT  NOT NULL,                       -- порядковый номер у пользователя (для Username_001)
    reference    TEXT NOT NULL,                       -- "PAA-00032-26_001"
    title        TEXT NOT NULL DEFAULT '',
    grid         TEXT[] NOT NULL,                     -- 21 строка по 15 символов: W . X ▢ ◯
    layout_hash  TEXT NOT NULL,                       -- sha256 раскладки
    status       TEXT NOT NULL DEFAULT 'untested' CHECK (status IN ('untested', 'ready', 'published')),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    published_at TIMESTAMPTZ,
    UNIQUE (user_id, seq),
    UNIQUE (user_id, layout_hash)                     -- одинаковые копии = накрутка открытия функций
);
CREATE INDEX IF NOT EXISTS mazes_status_created_idx ON mazes (status, created_at DESC);

CREATE TABLE IF NOT EXISTS maze_sessions (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    maze_id     INT  NOT NULL REFERENCES mazes(id) ON DELETE CASCADE,
    user_id     TEXT NOT NULL REFERENCES users(privy_id) ON DELETE CASCADE,
    monster_id  INT  NOT NULL REFERENCES monsters(id) ON DELETE CASCADE,
    test        BOOLEAN NOT NULL,
    seed        INT  NOT NULL,
    layout_hash TEXT NOT NULL,                        -- раскладка на момент старта; если изменилась, finish отклоняется
    chaser_ids  INT[] NOT NULL DEFAULT '{}',
    started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS maze_sessions_user_started_idx ON maze_sessions (user_id, started_at);

CREATE TABLE IF NOT EXISTS maze_runs (
    id          SERIAL PRIMARY KEY,
    session_id  UUID NOT NULL UNIQUE REFERENCES maze_sessions(id) ON DELETE CASCADE,
    maze_id     INT  NOT NULL REFERENCES mazes(id) ON DELETE CASCADE,
    monster_id  INT  NOT NULL REFERENCES monsters(id) ON DELETE CASCADE,
    user_id     TEXT NOT NULL REFERENCES users(privy_id) ON DELETE CASCADE,
    layout_hash TEXT NOT NULL,
    test        BOOLEAN NOT NULL,
    cleared     BOOLEAN NOT NULL,
    seconds     NUMERIC(8, 2) NOT NULL,
    gems        INT  NOT NULL,
    lives_lost  INT  NOT NULL,
    score       INT  NOT NULL,
    frames      INT  NOT NULL,
    moves       JSONB,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS maze_runs_board_idx ON maze_runs (maze_id, seconds, lives_lost) WHERE cleared AND NOT test;
CREATE INDEX IF NOT EXISTS maze_runs_maze_idx  ON maze_runs (maze_id, test, created_at);
CREATE INDEX IF NOT EXISTS maze_runs_user_idx  ON maze_runs (user_id) WHERE NOT test;
