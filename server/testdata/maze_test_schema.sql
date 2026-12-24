-- Минимальная схема для интеграционных тестов лабиринта (users и monsters в упрощённом виде).
CREATE TABLE users (
    privy_id text PRIMARY KEY,
    email    text,
    borf_id  text
);
CREATE TABLE monsters (
    id                serial PRIMARY KEY,
    user_id           text REFERENCES users(privy_id) ON DELETE CASCADE,
    name              text NOT NULL,
    status            text NOT NULL DEFAULT 'active',
    sprite_status     text NOT NULL DEFAULT 'ready',
    sprite_idle_url   text NOT NULL DEFAULT '',
    sprite_walk_url   text NOT NULL DEFAULT '',
    sprite_hit_url    text NOT NULL DEFAULT '',
    sprite_avatar_url text NOT NULL DEFAULT '',
    thumb_url         text NOT NULL DEFAULT '',
    is_demo           boolean NOT NULL DEFAULT false
);
