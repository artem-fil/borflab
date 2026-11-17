-- Роли доступа в админку (вместо хардкода двух email в middleware.go)
create table if not exists staff (
    email      text primary key check (email = lower(email)),
    role       text not null check (role in ('admin', 'viewer')),
    added_by   text,
    created_at timestamptz not null default now()
);

-- Сид: текущие админы (чтобы не потерять доступ после деплоя)
insert into staff (email, role, added_by) values
    ('iamjacksleastwastedlife@gmail.com', 'admin', 'seed'),
    ('paalwsm@gmail.com', 'admin', 'seed')
on conflict (email) do nothing;

-- Демо-монстр: им могут играть сотрудники (admin/viewer), не будучи владельцами.
-- Не больше одного.
alter table monsters add column if not exists is_demo boolean not null default false;
create unique index if not exists monsters_one_demo on monsters (is_demo) where is_demo;
