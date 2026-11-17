package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/mail"
	"strings"
	"sync"
	"time"
)

// ───────────────────────── роли ─────────────────────────

type Role string

const (
	RoleNone   Role = ""
	RoleViewer Role = "viewer" // видит админку, ничего не меняет
	RoleAdmin  Role = "admin"  // всё + управление доступом
)

func (r Role) rank() int {
	switch r {
	case RoleAdmin:
		return 2
	case RoleViewer:
		return 1
	}
	return 0
}

func (r Role) AtLeast(min Role) bool { return r.rank() > 0 && r.rank() >= min.rank() }
func (r Role) IsStaff() bool         { return r.rank() > 0 }
func (r Role) Valid() bool           { return r == RoleViewer || r == RoleAdmin }

func NormalizeEmail(s string) string { return strings.ToLower(strings.TrimSpace(s)) }

func ValidEmail(s string) bool {
	if s == "" || len(s) > 254 {
		return false
	}
	a, err := mail.ParseAddress(s)
	return err == nil && a.Address == s
}

// ───────────────────────── кэш ролей ─────────────────────────
// Роль проверяется на каждом запросе игры/админки, поэтому кэшируем на несколько секунд.
// Кэш в памяти одного процесса: при выдаче/отзыве прав вызывается Invalidate.

type staffEntry struct {
	role    Role
	expires time.Time
}

type StaffStore struct {
	db    *DB
	ttl   time.Duration
	mu    sync.Mutex
	cache map[string]staffEntry
}

func NewStaffStore(db *DB) *StaffStore {
	return &StaffStore{db: db, ttl: 15 * time.Second, cache: map[string]staffEntry{}}
}

func (s *StaffStore) RoleOf(ctx context.Context, email string) (Role, error) {
	email = NormalizeEmail(email)
	if email == "" {
		return RoleNone, nil
	}

	now := time.Now()
	s.mu.Lock()
	if e, ok := s.cache[email]; ok && now.Before(e.expires) {
		s.mu.Unlock()
		return e.role, nil
	}
	s.mu.Unlock()

	role, err := s.db.SelectStaffRole(ctx, email)
	if err != nil {
		return RoleNone, err
	}

	s.mu.Lock()
	if len(s.cache) > 1000 { // не даём кэшу расти бесконечно
		s.cache = map[string]staffEntry{}
	}
	s.cache[email] = staffEntry{role: role, expires: now.Add(s.ttl)}
	s.mu.Unlock()
	return role, nil
}

func (s *StaffStore) RoleOfClaims(ctx context.Context, c PrivyClaims) (Role, error) {
	email, ok := c.Email()
	if !ok {
		return RoleNone, nil
	}
	return s.RoleOf(ctx, email)
}

func (s *StaffStore) Invalidate() {
	s.mu.Lock()
	s.cache = map[string]staffEntry{}
	s.mu.Unlock()
}

// ───────────────────────── БД: staff ─────────────────────────

var (
	ErrLastAdmin       = errors.New("at least one admin must remain")
	ErrMonsterNotReady = errors.New("monster is not ready")
)

type StaffMember struct {
	Email   string
	Role    Role
	AddedBy string
	Created time.Time
}

func (db *DB) SelectStaffRole(ctx context.Context, email string) (Role, error) {
	var role string
	err := db.Conn.QueryRowContext(ctx, `select role from staff where email = $1`, email).Scan(&role)
	if errors.Is(err, sql.ErrNoRows) {
		return RoleNone, nil
	}
	if err != nil {
		return RoleNone, fmt.Errorf("failed to select staff role: %w", err)
	}
	return Role(role), nil
}

func (db *DB) SelectStaff(ctx context.Context) ([]StaffMember, error) {
	rows, err := db.Conn.QueryContext(ctx,
		`select email, role, coalesce(added_by, ''), created_at from staff order by role, email`)
	if err != nil {
		return nil, fmt.Errorf("failed to select staff: %w", err)
	}
	defer rows.Close()

	out := make([]StaffMember, 0)
	for rows.Next() {
		var m StaffMember
		var role string
		if err := rows.Scan(&m.Email, &role, &m.AddedBy, &m.Created); err != nil {
			return nil, fmt.Errorf("failed to scan staff: %w", err)
		}
		m.Role = Role(role)
		out = append(out, m)
	}
	return out, rows.Err()
}

// UpsertStaff выдаёт или меняет роль. Нельзя понизить последнего админа.
func (db *DB) UpsertStaff(ctx context.Context, email string, role Role, addedBy string) error {
	res, err := db.Conn.ExecContext(ctx, `
		insert into staff (email, role, added_by) values ($1, $2, $3)
		on conflict (email) do update set role = excluded.role
		where excluded.role = 'admin'
		   or staff.role <> 'admin'
		   or (select count(*) from staff where role = 'admin') > 1`,
		email, string(role), nullable(addedBy))
	if err != nil {
		return fmt.Errorf("failed to upsert staff: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrLastAdmin
	}
	return nil
}

// DeleteStaff отзывает доступ. sql.ErrNoRows — такого нет, ErrLastAdmin — это последний админ.
func (db *DB) DeleteStaff(ctx context.Context, email string) error {
	res, err := db.Conn.ExecContext(ctx, `
		delete from staff
		where email = $1
		  and (role <> 'admin' or (select count(*) from staff where role = 'admin') > 1)`, email)
	if err != nil {
		return fmt.Errorf("failed to delete staff: %w", err)
	}
	if n, _ := res.RowsAffected(); n > 0 {
		return nil
	}
	role, err := db.SelectStaffRole(ctx, email)
	if err != nil {
		return err
	}
	if role == RoleNone {
		return sql.ErrNoRows
	}
	return ErrLastAdmin
}

// ───────────────────────── БД: демо-монстр и доступ к монстрам ─────────────────────────

const monsterSelect = `
select
	id, user_id, experiment_id,
	mint_address, owner_address, stone_mint_address, card_state_address,
	name, height, weight, species, lore,
	movement_class, behaviour, personality, abilities, habitat,
	biome, rarity, stone,
	metadata_uri, image_cid,
	input_url, image_url, thumb_url,
	sprite_hit_url, sprite_walk_url, sprite_idle_url, sprite_avatar_url, sprite_status,
	serial_number, serial_stone, serial_biome, generation, status,
	signature, slot, minted, created
from monsters `

func scanMonsterFull(row *sql.Row) (Monster, error) {
	var m Monster
	err := row.Scan(
		&m.Id, &m.UserId, &m.ExperimentId,
		&m.MintAddress, &m.OwnerAddress, &m.StoneMintAddress, &m.CardStateAddress,
		&m.Name, &m.Height, &m.Weight, &m.Species, &m.Lore,
		&m.MovementClass, &m.Behaviour, &m.Personality, &m.Abilities, &m.Habitat,
		&m.Biome, &m.Rarity, &m.Stone,
		&m.MetadataUri, &m.ImageCid,
		&m.InputUrl, &m.ImageUrl, &m.ThumbUrl,
		&m.SpriteHitUrl, &m.SpriteWalkUrl, &m.SpriteIdleUrl, &m.SpriteAvatarUrl, &m.SpriteStatus,
		&m.SerialNumber, &m.SerialStone, &m.SerialBiome, &m.Generation, &m.Status,
		&m.Signature, &m.Slot, &m.Minted, &m.Created,
	)
	return m, err
}

// AccessMonster отдаёт монстра владельцу, а сотруднику (staff=true) — ещё и демо-монстра.
// Не найден и «чужой» неразличимы: sql.ErrNoRows.
func (db *DB) AccessMonster(ctx context.Context, id int, userID string, staff bool) (Monster, error) {
	return scanMonsterFull(db.Conn.QueryRowContext(ctx,
		monsterSelect+`where id = $1 and (user_id = $2 or ($3 and is_demo))`, id, userID, staff))
}

// MonsterPlayState: found — монстр доступен этому пользователю, ready — спрайты готовы.
func (db *DB) MonsterPlayState(ctx context.Context, userID string, monsterID int, staff bool) (found, ready bool, err error) {
	err = db.Conn.QueryRowContext(ctx,
		`select sprite_status = 'ready' from monsters where id = $1 and (user_id = $2 or ($3 and is_demo))`,
		monsterID, userID, staff).Scan(&ready)
	if errors.Is(err, sql.ErrNoRows) {
		return false, false, nil
	}
	if err != nil {
		return false, false, fmt.Errorf("failed to select monster play state: %w", err)
	}
	return true, ready, nil
}

func (db *DB) SelectDemoMonsterId(ctx context.Context) (int, bool, error) {
	var id int
	err := db.Conn.QueryRowContext(ctx, `select id from monsters where is_demo limit 1`).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, fmt.Errorf("failed to select demo monster: %w", err)
	}
	return id, true, nil
}

// SetDemoMonster делает монстра демо (снимая флаг с прежнего). Монстр должен быть с готовыми спрайтами.
func (db *DB) SetDemoMonster(ctx context.Context, id int) error {
	tx, err := db.Conn.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var ready bool
	err = tx.QueryRowContext(ctx, `select sprite_status = 'ready' from monsters where id = $1`, id).Scan(&ready)
	if err != nil { // в т.ч. sql.ErrNoRows
		return err
	}
	if !ready {
		return ErrMonsterNotReady
	}
	if _, err := tx.ExecContext(ctx, `update monsters set is_demo = false where is_demo`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `update monsters set is_demo = true where id = $1`, id); err != nil {
		return err
	}
	return tx.Commit()
}

func (db *DB) ClearDemoMonster(ctx context.Context) error {
	_, err := db.Conn.ExecContext(ctx, `update monsters set is_demo = false where is_demo`)
	return err
}
