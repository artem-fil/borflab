package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/lib/pq"
)

const (
	maxMazesPerUser    = 200
	mazeDifficultyMin  = 20 // разных игроков до первой оценки сложности
	mazeBoardHead      = 3
	mazeBoardNeighbors = 2
	mazeBoardFull      = 10
)

var (
	ErrMazeNotFound  = errors.New("maze not found")
	ErrMazeDuplicate = errors.New("you already have a maze with this layout")
	ErrMazeLimit     = errors.New("maze limit reached")
	ErrMazePublished = errors.New("a published maze cannot be changed")
	ErrMazeNotReady  = errors.New("the maze has not passed a test run")
)

type MazeBest struct {
	Seconds       float64
	Name          string
	BorfologistId string
}

// Maze — карточка лабиринта. Поля отдаются клиенту как есть (PascalCase).
type Maze struct {
	Id                   int
	Reference            string
	Title                string
	Grid                 []string
	Status               string
	IsMine               bool
	CreatorName          string // отдельных имён пользователей нет, поэтому это тот же BORFOLOGIST ID
	CreatorBorfologistId string
	Created              time.Time
	Plays                int
	Players              int
	Difficulty           *int
	TypicalSeconds       *float64
	Best                 *MazeBest
	MyBest               *float64
}

type mazeRowOwner struct {
	Maze
	OwnerId    string
	LayoutHash string
}

const mazeSelect = `
SELECT m.id, m.reference, m.title, m.grid, m.status, (m.user_id = $1), COALESCE(u.borf_id, ''),
       m.created_at, COALESCE(st.plays, 0), COALESCE(st.players, 0), diff.rating, st.typical,
       best.seconds, best.name, best.borf, my.seconds, m.user_id, m.layout_hash
FROM mazes m
JOIN users u ON u.privy_id = m.user_id
LEFT JOIN LATERAL (
    SELECT count(*) AS plays, count(DISTINCT monster_id) AS players,
           (percentile_cont(0.5) WITHIN GROUP (ORDER BY seconds) FILTER (WHERE cleared))::float8 AS typical
    FROM maze_runs WHERE maze_id = m.id AND NOT test
) st ON true
LEFT JOIN LATERAL (
    SELECT CASE WHEN s.n >= 20 THEN
        CASE WHEN s.ok * 5 >= s.n * 4 THEN 1 WHEN s.ok * 5 >= s.n * 3 THEN 2
             WHEN s.ok * 5 >= s.n * 2 THEN 3 WHEN s.ok * 5 >= s.n THEN 4 ELSE 5 END
    END AS rating
    FROM (SELECT count(*) AS n, count(*) FILTER (WHERE f.cleared) AS ok
          FROM (SELECT DISTINCT ON (r.user_id) r.user_id, r.cleared
                FROM maze_runs r WHERE r.maze_id = m.id AND NOT r.test AND r.user_id <> m.user_id
                ORDER BY r.user_id, r.created_at, r.id) f) s
) diff ON true
LEFT JOIN LATERAL (
    SELECT r.seconds::float8 AS seconds, mo.name AS name, COALESCE(bu.borf_id, '') AS borf
    FROM maze_runs r
    JOIN monsters mo ON mo.id = r.monster_id
    JOIN users bu ON bu.privy_id = r.user_id
    WHERE r.maze_id = m.id AND r.cleared AND NOT r.test
    ORDER BY r.seconds, r.lives_lost, r.created_at LIMIT 1
) best ON true
LEFT JOIN LATERAL (
    SELECT min(r.seconds)::float8 AS seconds FROM maze_runs r
    WHERE r.maze_id = m.id AND r.user_id = $1 AND r.cleared
      AND r.test = (m.user_id = $1 AND m.status <> 'published')
) my ON true
`

func scanMazeRow(sc interface{ Scan(...any) error }) (*mazeRowOwner, error) {
	var m mazeRowOwner
	var diff sql.NullInt64
	var typical, bestSec, mine sql.NullFloat64
	var bestName, bestBorf sql.NullString
	err := sc.Scan(&m.Id, &m.Reference, &m.Title, pq.Array(&m.Grid), &m.Status, &m.IsMine, &m.CreatorBorfologistId,
		&m.Created, &m.Plays, &m.Players, &diff, &typical, &bestSec, &bestName, &bestBorf, &mine, &m.OwnerId, &m.LayoutHash)
	if err != nil {
		return nil, err
	}
	m.CreatorName = m.CreatorBorfologistId
	if diff.Valid {
		d := int(diff.Int64)
		m.Difficulty = &d
	}
	if typical.Valid {
		m.TypicalSeconds = &typical.Float64
	}
	if bestSec.Valid {
		m.Best = &MazeBest{Seconds: bestSec.Float64, Name: bestName.String, BorfologistId: bestBorf.String}
	}
	if mine.Valid {
		m.MyBest = &mine.Float64
	}
	return &m, nil
}

// GetMazeFor: владелец видит любой свой лабиринт, остальные только опубликованные.
func (db *DB) GetMazeFor(ctx context.Context, id int, userID string) (*mazeRowOwner, error) {
	row := db.Conn.QueryRowContext(ctx, mazeSelect+` WHERE m.id = $2 AND (m.user_id = $1 OR m.status = 'published')`, userID, id)
	m, err := scanMazeRow(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrMazeNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("failed to select maze: %w", err)
	}
	return m, nil
}

// ListMazes: scope = mine | community. random=true отдаёт случайные; exclude убирает один id.
func (db *DB) ListMazes(ctx context.Context, userID, scope string, limit, offset int, random bool, exclude int) ([]Maze, int, error) {
	var where string
	switch scope {
	case "mine":
		where = `m.user_id = $1`
	default:
		where = `m.status = 'published' AND m.user_id <> $1`
	}
	args := []any{userID}
	if exclude > 0 {
		args = append(args, exclude)
		where += fmt.Sprintf(` AND m.id <> $%d`, len(args))
	}
	var total int
	if err := db.Conn.QueryRowContext(ctx, `SELECT count(*) FROM mazes m WHERE `+where, args...).Scan(&total); err != nil {
		return nil, 0, fmt.Errorf("failed to count mazes: %w", err)
	}
	order := `m.created_at DESC, m.id DESC`
	if random {
		order = `random()`
	}
	args = append(args, limit, offset)
	rows, err := db.Conn.QueryContext(ctx, fmt.Sprintf(mazeSelect+` WHERE %s ORDER BY %s LIMIT $%d OFFSET $%d`, where, order, len(args)-1, len(args)), args...)
	if err != nil {
		return nil, 0, fmt.Errorf("failed to list mazes: %w", err)
	}
	defer rows.Close()
	out := []Maze{}
	for rows.Next() {
		m, err := scanMazeRow(rows)
		if err != nil {
			return nil, 0, fmt.Errorf("failed to scan maze: %w", err)
		}
		out = append(out, m.Maze)
	}
	return out, total, rows.Err()
}

func isUniqueViolation(err error, constraintPart string) bool {
	var pe *pq.Error
	return errors.As(err, &pe) && pe.Code == "23505" && strings.Contains(pe.Constraint, constraintPart)
}

// CountUserMazes: сколько раскладок создал пользователь (по ним открываются функции).
func (db *DB) CountUserMazes(ctx context.Context, userID string) (int, error) {
	var n int
	err := db.Conn.QueryRowContext(ctx, `SELECT count(*) FROM mazes WHERE user_id = $1`, userID).Scan(&n)
	if err != nil {
		return 0, fmt.Errorf("failed to count user mazes: %w", err)
	}
	return n, nil
}

func mazeHandle(borfID string) string {
	h := strings.TrimSpace(strings.SplitN(borfID, "/", 2)[0])
	if h == "" {
		h = "BORF"
	}
	return h
}

// CreateMaze сохраняет лабиринт как untested; reference = <BORFOLOGIST ID>_NNN.
func (db *DB) CreateMaze(ctx context.Context, userID string, grid []string, title string) (int, error) {
	tx, err := db.Conn.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("failed to begin tx: %w", err)
	}
	defer tx.Rollback()

	var borf sql.NullString
	// блокировка строки пользователя сериализует создание: нумерация без дыр и гонок
	if err := tx.QueryRowContext(ctx, `SELECT borf_id FROM users WHERE privy_id = $1 FOR UPDATE`, userID).Scan(&borf); err != nil {
		return 0, fmt.Errorf("failed to lock user: %w", err)
	}
	var n, maxSeq int
	if err := tx.QueryRowContext(ctx, `SELECT count(*), COALESCE(max(seq), 0) FROM mazes WHERE user_id = $1`, userID).Scan(&n, &maxSeq); err != nil {
		return 0, fmt.Errorf("failed to count mazes: %w", err)
	}
	if n >= maxMazesPerUser {
		return 0, ErrMazeLimit
	}
	seq := maxSeq + 1
	ref := fmt.Sprintf("%s_%03d", mazeHandle(borf.String), seq)
	var id int
	err = tx.QueryRowContext(ctx, `
        INSERT INTO mazes (user_id, seq, reference, title, grid, layout_hash)
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
		userID, seq, ref, title, pq.Array(grid), MazeLayoutHash(grid)).Scan(&id)
	if isUniqueViolation(err, "layout_hash") {
		return 0, ErrMazeDuplicate
	}
	if err != nil {
		return 0, fmt.Errorf("failed to insert maze: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("failed to commit: %w", err)
	}
	return id, nil
}

// UpdateMaze правит свой неопубликованный лабиринт. Новая раскладка сбрасывает статус в untested
// и стирает старые тестовые забеги. Если раскладка не изменилась, статус сохраняется.
func (db *DB) UpdateMaze(ctx context.Context, userID string, id int, grid []string, title string) error {
	tx, err := db.Conn.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("failed to begin tx: %w", err)
	}
	defer tx.Rollback()

	var status, oldHash string
	err = tx.QueryRowContext(ctx, `SELECT status, layout_hash FROM mazes WHERE id = $1 AND user_id = $2 FOR UPDATE`, id, userID).Scan(&status, &oldHash)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrMazeNotFound
	}
	if err != nil {
		return fmt.Errorf("failed to lock maze: %w", err)
	}
	if status == "published" {
		return ErrMazePublished
	}
	hash := MazeLayoutHash(grid)
	if hash == oldHash {
		_, err = tx.ExecContext(ctx, `UPDATE mazes SET title = $2, updated_at = now() WHERE id = $1`, id, title)
	} else {
		_, err = tx.ExecContext(ctx, `
            UPDATE mazes SET title = $2, grid = $3, layout_hash = $4, status = 'untested', updated_at = now() WHERE id = $1`,
			id, title, pq.Array(grid), hash)
		if err == nil {
			_, err = tx.ExecContext(ctx, `DELETE FROM maze_runs WHERE maze_id = $1 AND test`, id)
		}
	}
	if isUniqueViolation(err, "layout_hash") {
		return ErrMazeDuplicate
	}
	if err != nil {
		return fmt.Errorf("failed to update maze: %w", err)
	}
	return tx.Commit()
}

func (db *DB) PublishMaze(ctx context.Context, userID string, id int) error {
	res, err := db.Conn.ExecContext(ctx, `
        UPDATE mazes SET status = 'published', published_at = now(), updated_at = now()
        WHERE id = $1 AND user_id = $2 AND status = 'ready'`, id, userID)
	if err != nil {
		return fmt.Errorf("failed to publish maze: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 1 {
		return nil
	}
	var status string
	err = db.Conn.QueryRowContext(ctx, `SELECT status FROM mazes WHERE id = $1 AND user_id = $2`, id, userID).Scan(&status)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrMazeNotFound
	}
	if err != nil {
		return fmt.Errorf("failed to read maze status: %w", err)
	}
	if status == "published" {
		return ErrMazePublished
	}
	return ErrMazeNotReady
}

type MazeProfile struct {
	Created        int
	Published      int
	LayoutsCleared int
	Gems           int
	Unlocks        struct{ Boost, Freeze bool }
}

func (db *DB) MazeProfileOf(ctx context.Context, userID string) (*MazeProfile, error) {
	var p MazeProfile
	err := db.Conn.QueryRowContext(ctx, `
        SELECT (SELECT count(*) FROM mazes WHERE user_id = $1),
               (SELECT count(*) FROM mazes WHERE user_id = $1 AND status = 'published'),
               (SELECT count(DISTINCT layout_hash) FROM maze_runs WHERE user_id = $1 AND cleared AND NOT test),
               (SELECT COALESCE(sum(gems), 0) FROM maze_runs WHERE user_id = $1 AND NOT test)`, userID).
		Scan(&p.Created, &p.Published, &p.LayoutsCleared, &p.Gems)
	if err != nil {
		return nil, fmt.Errorf("failed to select maze profile: %w", err)
	}
	un := MazeUnlocksFor(p.Created)
	p.Unlocks.Boost, p.Unlocks.Freeze = un.Boost, un.Freeze
	return &p, nil
}

// ───────────────────────── охотники и сессии ─────────────────────────

type MazeChaser struct {
	MonsterId     int
	Name          string
	BorfologistId string // ID владельца (человека), не монстра
	AvatarUrl     string
	IdleUrl       string
	WalkUrl       string
	HitUrl        string
}

const chaserCols = `mo.id, mo.name, COALESCE(u.borf_id, ''), COALESCE(mo.sprite_avatar_url, ''),
       COALESCE(mo.sprite_idle_url, ''), COALESCE(mo.sprite_walk_url, ''), COALESCE(mo.sprite_hit_url, '')`

func (db *DB) queryChasers(ctx context.Context, where string, args ...any) ([]MazeChaser, error) {
	rows, err := db.Conn.QueryContext(ctx, `SELECT `+chaserCols+` FROM monsters mo JOIN users u ON u.privy_id = mo.user_id WHERE `+where, args...)
	if err != nil {
		return nil, fmt.Errorf("failed to select chasers: %w", err)
	}
	defer rows.Close()
	var out []MazeChaser
	for rows.Next() {
		var c MazeChaser
		if err := rows.Scan(&c.MonsterId, &c.Name, &c.BorfologistId, &c.AvatarUrl, &c.IdleUrl, &c.WalkUrl, &c.HitUrl); err != nil {
			return nil, fmt.Errorf("failed to scan chaser: %w", err)
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// PickMazeChasers: n случайных чужих монстров с готовыми спрайтами, по возможности от разных владельцев.
// Если чужих не хватает (dev/пустая база), добираем своими другими монстрами.
func (db *DB) PickMazeChasers(ctx context.Context, userID string, ownMonsterID, n int) ([]MazeChaser, error) {
	const ready = `mo.sprite_status = 'ready' AND mo.status = 'active'`
	pool, err := db.queryChasers(ctx, ready+` AND mo.user_id <> $1 ORDER BY random() LIMIT 40`, userID)
	if err != nil {
		return nil, err
	}
	var out []MazeChaser
	owners := map[string]bool{}
	taken := map[int]bool{}
	for _, c := range pool { // сначала разные владельцы
		if len(out) == n {
			break
		}
		if !owners[c.BorfologistId] {
			owners[c.BorfologistId] = true
			taken[c.MonsterId] = true
			out = append(out, c)
		}
	}
	for _, c := range pool { // потом любые чужие
		if len(out) == n {
			break
		}
		if !taken[c.MonsterId] {
			taken[c.MonsterId] = true
			out = append(out, c)
		}
	}
	if len(out) < n {
		own, err := db.queryChasers(ctx, ready+` AND mo.user_id = $1 AND mo.id <> $2 ORDER BY random() LIMIT $3`, userID, ownMonsterID, n-len(out))
		if err != nil {
			return nil, err
		}
		out = append(out, own...)
	}
	return out, nil
}

func (db *DB) CountRecentMazeSessions(ctx context.Context, userID string, since time.Time) (int, error) {
	var n int
	err := db.Conn.QueryRowContext(ctx, `SELECT count(*) FROM maze_sessions WHERE user_id = $1 AND started_at >= $2`, userID, since).Scan(&n)
	if err != nil {
		return 0, fmt.Errorf("failed to count maze sessions: %w", err)
	}
	return n, nil
}

func (db *DB) CreateMazeSession(ctx context.Context, mazeID int, userID string, monsterID int, test bool, seed int32, hash string, chaserIDs []int) (string, error) {
	var id string
	err := db.Conn.QueryRowContext(ctx, `
        INSERT INTO maze_sessions (maze_id, user_id, monster_id, test, seed, layout_hash, chaser_ids)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id::text`,
		mazeID, userID, monsterID, test, seed, hash, pq.Array(chaserIDs)).Scan(&id)
	if err != nil {
		return "", fmt.Errorf("failed to create maze session: %w", err)
	}
	return id, nil
}

type ClaimedMazeSession struct {
	MonsterId  int
	Test       bool
	Seed       int32
	LayoutHash string
	Elapsed    float64
}

// ClaimMazeSession атомарно «сжигает» сессию: второй finish получит nil.
func (db *DB) ClaimMazeSession(ctx context.Context, sid, userID string, mazeID int) (*ClaimedMazeSession, error) {
	var s ClaimedMazeSession
	err := db.Conn.QueryRowContext(ctx, `
        UPDATE maze_sessions SET finished_at = now()
        WHERE id = $1::uuid AND user_id = $2 AND maze_id = $3 AND finished_at IS NULL
        RETURNING monster_id, test, seed, layout_hash, EXTRACT(EPOCH FROM (now() - started_at))::float8`,
		sid, userID, mazeID).Scan(&s.MonsterId, &s.Test, &s.Seed, &s.LayoutHash, &s.Elapsed)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("failed to claim maze session: %w", err)
	}
	return &s, nil
}

// ───────────────────────── забеги и лидерборд ─────────────────────────

type MazeRunIn struct {
	SessionId, UserId, Hash string
	MazeId, MonsterId       int
	Test, Cleared           bool
	Seconds                 float64
	Gems, LivesLost         int
	Score, Frames           int
	Moves                   []byte
}

// MazeRecordSeconds: лучшее публичное время лабиринта (до вставки текущего забега).
func (db *DB) MazeRecordSeconds(ctx context.Context, mazeID int) (float64, bool, error) {
	var v sql.NullFloat64
	err := db.Conn.QueryRowContext(ctx, `SELECT min(seconds)::float8 FROM maze_runs WHERE maze_id = $1 AND cleared AND NOT test`, mazeID).Scan(&v)
	if err != nil {
		return 0, false, fmt.Errorf("failed to select maze record: %w", err)
	}
	return v.Float64, v.Valid, nil
}

func (db *DB) InsertMazeRun(ctx context.Context, r MazeRunIn) error {
	_, err := db.Conn.ExecContext(ctx, `
        INSERT INTO maze_runs (session_id, maze_id, monster_id, user_id, layout_hash, test, cleared, seconds, gems, lives_lost, score, frames, moves)
        VALUES ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
		r.SessionId, r.MazeId, r.MonsterId, r.UserId, r.Hash, r.Test, r.Cleared, r.Seconds, r.Gems, r.LivesLost, r.Score, r.Frames, r.Moves)
	if err != nil {
		return fmt.Errorf("failed to insert maze run: %w", err)
	}
	return nil
}

// MarkMazeReady: untested -> ready после успешного теста (только если раскладка не менялась).
func (db *DB) MarkMazeReady(ctx context.Context, mazeID int, hash string) (string, error) {
	_, err := db.Conn.ExecContext(ctx, `UPDATE mazes SET status = 'ready', updated_at = now() WHERE id = $1 AND status = 'untested' AND layout_hash = $2`, mazeID, hash)
	if err != nil {
		return "", fmt.Errorf("failed to mark maze ready: %w", err)
	}
	var s string
	if err := db.Conn.QueryRowContext(ctx, `SELECT status FROM mazes WHERE id = $1`, mazeID).Scan(&s); err != nil {
		return "", fmt.Errorf("failed to read maze status: %w", err)
	}
	return s, nil
}

func (db *DB) MazePersonalBest(ctx context.Context, mazeID int, userID string, test bool) (float64, bool, error) {
	var v sql.NullFloat64
	err := db.Conn.QueryRowContext(ctx, `
        SELECT min(seconds)::float8 FROM maze_runs WHERE maze_id = $1 AND user_id = $2 AND cleared AND test = $3`,
		mazeID, userID, test).Scan(&v)
	if err != nil {
		return 0, false, fmt.Errorf("failed to select personal best: %w", err)
	}
	return v.Float64, v.Valid, nil
}

func (db *DB) MazesCompletedBy(ctx context.Context, userID string) (int, error) {
	var n int
	err := db.Conn.QueryRowContext(ctx, `SELECT count(DISTINCT maze_id) FROM maze_runs WHERE user_id = $1 AND cleared AND NOT test`, userID).Scan(&n)
	if err != nil {
		return 0, fmt.Errorf("failed to count completed mazes: %w", err)
	}
	return n, nil
}

const mazeBestCTE = `
WITH best AS (
    SELECT DISTINCT ON (monster_id) monster_id, seconds, lives_lost, created_at
    FROM maze_runs WHERE maze_id = $1 AND cleared AND NOT test
    ORDER BY monster_id, seconds, lives_lost, created_at
), ranked AS (
    SELECT b.*, rank() OVER (ORDER BY b.seconds, b.lives_lost) AS rk, count(*) OVER () AS total FROM best b
)`

// MonsterMazeRank: место BORF'а в лидерборде лабиринта (0, если он ещё не проходил).
func (db *DB) MonsterMazeRank(ctx context.Context, mazeID, monsterID int) (rank, total int, err error) {
	err = db.Conn.QueryRowContext(ctx, mazeBestCTE+` SELECT rk, total FROM ranked WHERE monster_id = $2`, mazeID, monsterID).Scan(&rank, &total)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, 0, nil
	}
	if err != nil {
		return 0, 0, fmt.Errorf("failed to select maze rank: %w", err)
	}
	return rank, total, nil
}

type MazeBoardRow struct {
	Rank          int
	Name          string
	BorfologistId string
	AvatarUrl     string
	Seconds       float64
	Me            bool
}

type MazeBoard struct {
	Completed int // успешных публичных прохождений
	Borfs     int // разных BORF'ов, прошедших лабиринт
	Rows      []MazeBoardRow
}

// MazeLeaderboard: топ-3 и окно вокруг текущего BORF'а (или топ-10, если он в десятке / ещё не проходил).
func (db *DB) MazeLeaderboard(ctx context.Context, mazeID, monsterID int) (*MazeBoard, error) {
	b := &MazeBoard{Rows: []MazeBoardRow{}}
	err := db.Conn.QueryRowContext(ctx, `
        SELECT count(*), count(DISTINCT monster_id) FROM maze_runs WHERE maze_id = $1 AND cleared AND NOT test`, mazeID).
		Scan(&b.Completed, &b.Borfs)
	if err != nil {
		return nil, fmt.Errorf("failed to count maze board: %w", err)
	}
	rows, err := db.Conn.QueryContext(ctx, mazeBestCTE+`,
    me AS (SELECT rk FROM ranked WHERE monster_id = $2)
    SELECT r.rk, mo.name, COALESCE(u.borf_id, ''),
           COALESCE(NULLIF(mo.sprite_avatar_url, ''), NULLIF(mo.thumb_url, ''), ''),
           r.seconds::float8, r.monster_id = $2
    FROM ranked r
    JOIN monsters mo ON mo.id = r.monster_id
    JOIN users u ON u.privy_id = mo.user_id
    LEFT JOIN me ON true
    WHERE (me.rk IS NULL OR me.rk <= $3) AND r.rk <= $3
       OR me.rk > $3 AND (r.rk <= $4 OR r.rk BETWEEN me.rk - $5 AND me.rk + $5)
    ORDER BY r.rk, r.seconds, r.created_at`, mazeID, monsterID, mazeBoardFull, mazeBoardHead, mazeBoardNeighbors)
	if err != nil {
		return nil, fmt.Errorf("failed to select maze board: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var r MazeBoardRow
		if err := rows.Scan(&r.Rank, &r.Name, &r.BorfologistId, &r.AvatarUrl, &r.Seconds, &r.Me); err != nil {
			return nil, fmt.Errorf("failed to scan maze board: %w", err)
		}
		b.Rows = append(b.Rows, r)
	}
	return b, rows.Err()
}
