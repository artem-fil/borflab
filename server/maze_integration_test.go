package main

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"database/sql"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"image"
	"image/png"
	"io"
	mrand "math/rand"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// Интеграционные тесты: настоящий роутер, JWT, SQL. Нужна пустая БД Postgres:
//   MAZE_TEST_DB='postgres://user:pass@127.0.0.1:5432/dbname?sslmode=disable' go test -run Maze ./...
// Тест сам создаёт отдельную schema и удаляет её по окончании.

type mazeRig struct {
	t    *testing.T
	srv  *httptest.Server
	db   *DB
	key  *ecdsa.PrivateKey
	seq  int
	mons map[string]int

	lastMultipartType string
}

func newMazeRig(t *testing.T) *mazeRig {
	dsn := os.Getenv("MAZE_TEST_DB")
	if dsn == "" {
		t.Skip("MAZE_TEST_DB is not set")
	}
	admin, err := sql.Open("postgres", dsn)
	if err != nil {
		t.Fatal(err)
	}
	var rb [6]byte
	rand.Read(rb[:])
	schema := fmt.Sprintf("mt_%x", rb)
	if _, err := admin.Exec("CREATE SCHEMA " + schema); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { admin.Exec("DROP SCHEMA " + schema + " CASCADE"); admin.Close() })

	sep := "?"
	if strings.Contains(dsn, "?") {
		sep = "&"
	}
	conn, err := sql.Open("postgres", dsn+sep+"search_path="+schema)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	for _, f := range []string{"testdata/maze_test_schema.sql", "sql/migrations/2026-12-18_maze.sql"} {
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := conn.Exec(string(b)); err != nil {
			t.Fatalf("%s: %v", f, err)
		}
	}
	// повторное применение миграции должно быть безвредным
	b, _ := os.ReadFile("sql/migrations/2026-12-18_maze.sql")
	if _, err := conn.Exec(string(b)); err != nil {
		t.Fatalf("migration is not idempotent: %v", err)
	}

	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	der, _ := x509.MarshalPKIXPublicKey(&key.PublicKey)
	pemKey := pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der})

	db := &DB{Conn: conn}
	a := &api{cfg: &Config{OpenAIToken: "test-token"}, db: db, staff: NewStaffStore(db)}
	mw := &Middleware{cfg: PrivyConfig{AppId: "app"}, pemKey: pemKey, staff: a.staff}
	srv := httptest.NewServer(NewRouter(mw, a))
	t.Cleanup(srv.Close)
	return &mazeRig{t: t, srv: srv, db: db, key: key, mons: map[string]int{}}
}

// addUser создаёт пользователя с одним готовым монстром.
func (r *mazeRig) addUser(name string) string {
	r.seq++
	uid := fmt.Sprintf("did:privy:%s", name)
	borf := fmt.Sprintf("T%02d-%05d-26/I", r.seq, r.seq)
	if _, err := r.db.Conn.Exec(`INSERT INTO users (privy_id, email, borf_id) VALUES ($1, $2, $3)`, uid, name+"@x.test", borf); err != nil {
		r.t.Fatal(err)
	}
	var mid int
	if err := r.db.Conn.QueryRow(`INSERT INTO monsters (user_id, name, sprite_avatar_url, sprite_idle_url, sprite_walk_url, sprite_hit_url)
        VALUES ($1, $2, 'https://x/a.png', 'https://x/i.png', 'https://x/w.png', 'https://x/h.png') RETURNING id`, uid, strings.ToUpper(name)+"-MON").Scan(&mid); err != nil {
		r.t.Fatal(err)
	}
	r.mons[uid] = mid
	return uid
}

func (r *mazeRig) token(uid string) string {
	tok := jwt.NewWithClaims(jwt.SigningMethodES256, jwt.MapClaims{"sub": uid, "aud": "app", "iss": "privy.io", "exp": time.Now().Add(time.Hour).Unix()})
	s, err := tok.SignedString(r.key)
	if err != nil {
		r.t.Fatal(err)
	}
	return s
}

func (r *mazeRig) do(uid, method, path string, body any, out any) int {
	r.t.Helper()
	var rd io.Reader
	ct := ""
	switch b := body.(type) {
	case nil:
	case *bytes.Buffer:
		rd = b
	default:
		raw, _ := json.Marshal(b)
		rd = bytes.NewReader(raw)
		ct = "application/json"
	}
	req, _ := http.NewRequest(method, r.srv.URL+path, rd)
	if ct != "" {
		req.Header.Set("Content-Type", ct)
	}
	if uid != "" {
		req.Header.Set("Authorization", "Bearer "+r.token(uid))
	}
	if mp, ok := body.(*bytes.Buffer); ok && mp != nil {
		req.Header.Set("Content-Type", r.lastMultipartType)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		r.t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	if out != nil && resp.StatusCode < 300 {
		if err := json.Unmarshal(raw, out); err != nil {
			r.t.Fatalf("%s %s: bad json %s", method, path, raw)
		}
	}
	return resp.StatusCode
}

// ───────────────────────── клиентская симуляция ─────────────────────────

// botRun играет как клиент: даёт ввод по кадрам, повторяя логику игрового цикла. delay откладывает первый ход.
// Игра идёт «змейкой» по комнате бегуна (в sealedGrid охотники заперты и не мешают).
func botRun(grid []string, seed int32, delay int) ([]MazeMove, *MazeReplay) {
	g := NewMazeGame(grid, mulberry32(uint32(seed)))
	var moves []MazeMove
	turn := func(frame, d int) {
		moves = append(moves, MazeMove{F: frame, D: d})
		g.Turn(d)
	}
	horiz, pending, started := 1, -1, false
	for frame := 0; frame < 60*600; frame++ {
		if frame >= delay && g.status == "playing" {
			m := g.runner
			switch {
			case !started:
				turn(frame, horiz)
				started = true
			case pending >= 0 && m.d == 2: // уже едем вниз: ставим поворот на ближайший перекрёсток
				turn(frame, pending)
				pending = -1
			case m.d < 0 && pending < 0: // упёрлись в стену: вниз на одну клетку, затем в обратную сторону
				horiz = 4 - horiz // 1 <-> 3
				pending = horiz
				turn(frame, 2)
			}
		}
		g.Update(mazeStep)
		if g.status == "caught" {
			g.resume()
			continue
		}
		if g.status == "cleared" || g.status == "failed" {
			break
		}
	}
	rep, _ := ReplayMaze(grid, seed, moves)
	return moves, rep
}

// sealedGrid: охотники заперты в своих углах, бегун всегда проходит лабиринт.
func sealedGrid() []string {
	g := make([][]rune, mazeRows)
	for r := range g {
		g[r] = make([]rune, mazeCols)
		for c := range g[r] {
			g[r][c] = '.'
			if r == 0 || r == mazeRows-1 || c == 0 || c == mazeCols-1 || c == 7 || r == 10 {
				g[r][c] = 'W'
			}
		}
	}
	out := make([]string, mazeRows)
	for r := range g {
		out[r] = string(g[r])
	}
	return out
}

func demoGrid() []string {
	return append([]string{}, MazeDemoGrid...)
}

// variantGrid: 31 различных валидных раскладок (одиночные стены в нижнем коридоре).
func variantGrid(i int) []string {
	g := demoGrid()
	row := []rune(g[19])
	for bit, col := range []int{3, 5, 7, 9, 11} {
		if i&(1<<bit) != 0 {
			row[col] = 'W'
		}
	}
	g[19] = string(row)
	return g
}

type sessionResp struct {
	SessionId string
	Seed      int32
	Chasers   []MazeChaser
	Unlocks   struct{ Boost, Freeze bool }
}
type finishResp struct {
	Record         bool
	Rank, Total    int
	Best           *float64
	Score          int
	MazeStatus     string
	MazesCompleted int
	Seconds        float64
	Gems           int
	LivesLost      int
}
type mazeResp struct{ Maze Maze }

func (r *mazeRig) createMaze(uid string, grid []string, title string) Maze {
	r.t.Helper()
	var out mazeResp
	if code := r.do(uid, "POST", "/api/mazes", map[string]any{"grid": grid, "title": title}, &out); code != 201 {
		r.t.Fatalf("create maze: %d", code)
	}
	return out.Maze
}

func (r *mazeRig) startSession(uid string, mazeID int, test bool, want int) sessionResp {
	r.t.Helper()
	var s sessionResp
	code := r.do(uid, "POST", fmt.Sprintf("/api/mazes/%d/sessions", mazeID), map[string]any{"monster_id": r.mons[uid], "test": test}, &s)
	if code != want {
		r.t.Fatalf("start session: got %d want %d", code, want)
	}
	return s
}

// finish отправляет результат; перед этим «состаривает» сессию, как будто игрок реально играл столько секунд.
func (r *mazeRig) finish(uid string, mazeID int, s sessionResp, body map[string]any) (int, finishResp) {
	if secs, ok := body["seconds"].(float64); ok {
		r.db.Conn.Exec(`UPDATE maze_sessions SET started_at = now() - make_interval(secs => $2) WHERE id = $1::uuid`, s.SessionId, secs+10)
	}
	return r.finishRaw(uid, mazeID, s, body)
}

func (r *mazeRig) finishRaw(uid string, mazeID int, s sessionResp, body map[string]any) (int, finishResp) {
	var f finishResp
	code := r.do(uid, "POST", fmt.Sprintf("/api/mazes/%d/sessions/%s/finish", mazeID, s.SessionId), body, &f)
	return code, f
}

func finishBody(rep *MazeReplay, moves []MazeMove) map[string]any {
	return map[string]any{"result": rep.Result, "seconds": rep.Seconds, "frames": rep.Frames, "moves": moves}
}

// ───────────────────────── тесты ─────────────────────────

func TestMazeEndToEnd(t *testing.T) {
	r := newMazeRig(t)
	a := r.addUser("alice")
	b := r.addUser("bob")
	c := r.addUser("carol")
	r.addUser("dave")
	r.addUser("erin")

	if code := r.do("", "GET", "/api/mazes/me", nil, nil); code != 401 {
		t.Fatalf("no token must be 401, got %d", code)
	}

	var me MazeProfile
	r.do(a, "GET", "/api/mazes/me", nil, &me)
	if me.Created != 0 || me.Unlocks.Boost || me.Unlocks.Freeze {
		t.Fatalf("fresh profile: %+v", me)
	}

	// ── создание и валидация
	bad := demoGrid()
	bad[0] = "WWWW.WWWWWWWWWW"
	for name, g := range map[string][]string{"gap": bad, "short": demoGrid()[:20], "unclear": append([]string{"W?WWWWWWWWWWWWW"}, demoGrid()[1:]...)} {
		if code := r.do(a, "POST", "/api/mazes", map[string]any{"grid": g}, nil); code != 422 {
			t.Fatalf("%s grid: got %d want 422", name, code)
		}
	}
	locked := sealedGrid()
	row := []rune(locked[2])
	row[5], row[2] = '▢', '◯'
	locked[2] = string(row)
	m1 := r.createMaze(a, locked, "  Sealed\x00Room  ")
	if m1.Reference != "T01-00001-26_001" || m1.Status != "untested" || !m1.IsMine || m1.Title != "SealedRoom" {
		t.Fatalf("maze 1: %+v", m1)
	}
	if strings.ContainsAny(strings.Join(m1.Grid, ""), "▢◯") {
		t.Fatalf("locked functions must be stripped: %v", m1.Grid[2])
	}
	if code := r.do(a, "POST", "/api/mazes", map[string]any{"grid": locked}, nil); code != 409 {
		t.Fatalf("duplicate layout must be 409, got %d", code)
	}

	// ── открытие функций: ◯ после 3 созданных, ▢ после 6
	r.createMaze(a, variantGrid(1), "")
	r.createMaze(a, variantGrid(2), "")
	r.do(a, "GET", "/api/mazes/me", nil, &me)
	if me.Created != 3 || !me.Unlocks.Boost || me.Unlocks.Freeze {
		t.Fatalf("after 3 mazes: %+v", me)
	}
	withBoost := variantGrid(3)
	row = []rune(withBoost[14])
	row[2], row[12] = '◯', '▢'
	withBoost[14] = string(row)
	m4 := r.createMaze(a, withBoost, "")
	if !strings.Contains(m4.Grid[14], "◯") || strings.Contains(m4.Grid[14], "▢") {
		t.Fatalf("boost kept, freeze stripped expected: %s", m4.Grid[14])
	}
	r.createMaze(a, variantGrid(4), "")
	r.createMaze(a, variantGrid(5), "")
	r.do(a, "GET", "/api/mazes/me", nil, &me)
	if me.Created != 6 || !me.Unlocks.Freeze {
		t.Fatalf("after 6 mazes: %+v", me)
	}

	// ── видимость и сессии
	var list struct {
		Mazes []Maze
		Total int
	}
	r.do(b, "GET", "/api/mazes?scope=community", nil, &list)
	if list.Total != 0 {
		t.Fatalf("others must not see unpublished mazes: %+v", list)
	}
	if code := r.do(b, "POST", fmt.Sprintf("/api/mazes/%d/sessions", m1.Id), map[string]any{"monster_id": r.mons[b]}, nil); code != 404 {
		t.Fatalf("stranger on unpublished maze: got %d want 404", code)
	}
	r.startSession(a, m1.Id, false, 403) // untested: сначала тест
	foreign := r.mons[b]
	if code := r.do(a, "POST", fmt.Sprintf("/api/mazes/%d/sessions", m1.Id), map[string]any{"monster_id": foreign, "test": true}, nil); code != 404 {
		t.Fatalf("someone else's monster: got %d want 404", code)
	}

	s := r.startSession(a, m1.Id, true, 201)
	if len(s.Chasers) != 3 {
		t.Fatalf("want 3 chasers, got %d", len(s.Chasers))
	}
	seenOwner := map[string]bool{}
	for _, ch := range s.Chasers {
		if ch.MonsterId == r.mons[a] || ch.Name == "" || ch.WalkUrl == "" || ch.BorfologistId == "" || seenOwner[ch.BorfologistId] {
			t.Fatalf("bad chaser %+v", ch)
		}
		seenOwner[ch.BorfologistId] = true
	}

	// ── подделки не проходят (и каждая попытка сжигает сессию)
	moves, rep := botRun(m1.Grid, s.Seed, 0)
	if rep.Result != "cleared" {
		t.Fatalf("bot must clear the sealed maze: %+v", rep)
	}
	cheat := finishBody(rep, moves)
	cheat["seconds"] = 1.5
	if code, _ := r.finish(a, m1.Id, s, cheat); code != 400 {
		t.Fatalf("forged time: got %d want 400", code)
	}
	if code, _ := r.finish(a, m1.Id, s, finishBody(rep, moves)); code != 400 {
		t.Fatalf("burnt session must not be reusable, got %d", code)
	}

	// ── слишком быстро: симуляция не может быть длиннее реального времени сессии
	s = r.startSession(a, m1.Id, true, 201)
	moves, rep = botRun(m1.Grid, s.Seed, 0)
	if code, _ := r.finishRaw(a, m1.Id, s, finishBody(rep, moves)); code != 400 {
		t.Fatalf("instant run: got %d want 400", code)
	}

	// ── честный тест -> Ready
	s = r.startSession(a, m1.Id, true, 201)
	moves, rep = botRun(m1.Grid, s.Seed, 0)
	code, f := r.finish(a, m1.Id, s, finishBody(rep, moves))
	if code != 200 || f.MazeStatus != "ready" || f.Rank != 0 || f.Best == nil || f.Gems != rep.TotalGems || f.Score != MazeScore(rep.Gems, rep.Seconds, true) {
		t.Fatalf("test finish: %d %+v", code, f)
	}
	var one mazeResp
	r.do(a, "GET", "/api/mazes?scope=mine&limit=50", nil, &list)
	for _, m := range list.Mazes {
		if m.Id == m1.Id && m.Status != "ready" {
			t.Fatalf("status after test: %s", m.Status)
		}
	}
	if code := r.do(b, "POST", fmt.Sprintf("/api/mazes/%d/publish", m1.Id), nil, nil); code != 404 {
		t.Fatalf("stranger publish: got %d want 404", code)
	}
	if code := r.do(a, "POST", fmt.Sprintf("/api/mazes/%d/publish", m1.Id), nil, &one); code != 200 || one.Maze.Status != "published" {
		t.Fatalf("publish: %d %+v", code, one.Maze)
	}
	if code := r.do(a, "PUT", fmt.Sprintf("/api/mazes/%d", m1.Id), map[string]any{"grid": m1.Grid}, nil); code != 409 {
		t.Fatalf("published maze cannot be edited, got %d", code)
	}
	r.startSession(a, m1.Id, true, 403) // тесты только до публикации

	// ── публичная игра и лидерборд
	r.do(b, "GET", "/api/mazes?scope=community&random=1&limit=1", nil, &list)
	if list.Total != 1 || len(list.Mazes) != 1 || list.Mazes[0].Id != m1.Id || list.Mazes[0].IsMine {
		t.Fatalf("community list: %+v", list)
	}
	sb := r.startSession(b, m1.Id, false, 201)
	mb, repB := botRun(m1.Grid, sb.Seed, 0)
	code, fb := r.finish(b, m1.Id, sb, finishBody(repB, mb))
	if code != 200 || !fb.Record || fb.Rank != 1 || fb.Total != 1 || fb.MazesCompleted != 1 {
		t.Fatalf("bob finish: %d %+v", code, fb)
	}
	sc := r.startSession(c, m1.Id, false, 201)
	mc, repC := botRun(m1.Grid, sc.Seed, 180) // стоял 3 секунды: медленнее
	code, fc := r.finish(c, m1.Id, sc, finishBody(repC, mc))
	if code != 200 || fc.Record || fc.Rank != 2 || fc.Total != 2 {
		t.Fatalf("carol finish: %d %+v", code, fc)
	}
	var board MazeBoard
	r.do(c, "GET", fmt.Sprintf("/api/mazes/%d/leaderboard?monster_id=%d", m1.Id, r.mons[c]), nil, &board)
	if board.Completed != 2 || board.Borfs != 2 || len(board.Rows) != 2 || board.Rows[0].Rank != 1 || board.Rows[0].Me || !board.Rows[1].Me ||
		board.Rows[0].Seconds >= board.Rows[1].Seconds || board.Rows[0].BorfologistId == "" || board.Rows[0].AvatarUrl == "" {
		t.Fatalf("board: %+v", board)
	}
	var detail struct{ Mazes []Maze }
	r.do(c, "GET", "/api/mazes?scope=community", nil, &detail)
	got := detail.Mazes[0]
	if got.Plays != 2 || got.Players != 2 || got.Best == nil || got.Best.Seconds != repB.Seconds || got.MyBest == nil || *got.MyBest != repC.Seconds || got.Difficulty != nil {
		t.Fatalf("maze stats: %+v best=%+v my=%v", got, got.Best, got.MyBest)
	}

	// ── профиль: LayoutsCleared считает разные раскладки, реплеи не накручивают
	s2 := r.startSession(b, m1.Id, false, 201)
	m2, rep2 := botRun(m1.Grid, s2.Seed, 0)
	r.finish(b, m1.Id, s2, finishBody(rep2, m2))
	var meB MazeProfile
	r.do(b, "GET", "/api/mazes/me", nil, &meB)
	if meB.LayoutsCleared != 1 || meB.Gems != 2*rep2.Gems {
		t.Fatalf("bob profile: %+v", meB)
	}

	// ── редактирование неопубликованного: сбрасывает статус и тестовые прогоны
	m5 := r.createMaze(b, sealedGrid(), "mine")
	st := r.startSession(b, m5.Id, true, 201)
	mv, rp := botRun(m5.Grid, st.Seed, 0)
	if code, ff := r.finish(b, m5.Id, st, finishBody(rp, mv)); code != 200 || ff.MazeStatus != "ready" {
		t.Fatalf("bob test: %d %+v", code, ff)
	}
	edited := sealedGrid()
	row = []rune(edited[18])
	row[3] = 'W'
	edited[18] = string(row)
	if code := r.do(b, "PUT", fmt.Sprintf("/api/mazes/%d", m5.Id), map[string]any{"grid": edited, "title": "v2"}, &one); code != 200 || one.Maze.Status != "untested" || one.Maze.MyBest != nil {
		t.Fatalf("edit resets tests: %d %+v", code, one.Maze)
	}
	if code := r.do(b, "POST", fmt.Sprintf("/api/mazes/%d/publish", m5.Id), nil, nil); code != 409 {
		t.Fatalf("publish without test: got %d want 409", code)
	}
	// старая сессия не должна засчитаться на изменённой раскладке
	st2 := r.startSession(b, m5.Id, true, 201)
	r.do(b, "PUT", fmt.Sprintf("/api/mazes/%d", m5.Id), map[string]any{"grid": sealedGrid(), "title": "v3"}, nil)
	mv, rp = botRun(edited, st2.Seed, 0)
	if code, _ := r.finish(b, m5.Id, st2, finishBody(rp, mv)); code != 409 {
		t.Fatalf("run on changed maze: got %d want 409", code)
	}

	// ── произвольный (проигрышный) забег принимается и проверяется
	sf := r.startSession(a, m4.Id, true, 201)
	rng := newTestRand(7)
	var randMoves []MazeMove
	g := NewMazeGame(m4.Grid, mulberry32(uint32(sf.Seed)))
	frame := 0
	for ; frame < 60*300; frame++ {
		if frame%11 == 0 {
			d := rng.Intn(4)
			randMoves = append(randMoves, MazeMove{F: frame, D: d})
			g.Turn(d)
		}
		g.Update(mazeStep)
		if g.status == "caught" {
			g.resume()
		} else if g.status == "failed" || g.status == "cleared" {
			frame++
			break
		}
	}
	repR, _ := ReplayMaze(m4.Grid, sf.Seed, randMoves)
	if repR.Result == "running" {
		t.Skip("random run did not end; skipping")
	}
	code, ff := r.finish(a, m4.Id, sf, finishBody(repR, randMoves))
	if code != 200 || ff.LivesLost != repR.LivesLost || ff.Gems != repR.Gems {
		t.Fatalf("random run: %d %+v vs %+v", code, ff, repR)
	}
	if repR.Result == "failed" && ff.MazeStatus != "untested" {
		t.Fatalf("failed test must not unlock publishing: %+v", ff)
	}
}

func TestMazeBoardWindowAndDifficulty(t *testing.T) {
	r := newMazeRig(t)
	owner := r.addUser("owner")
	m := r.createMaze(owner, sealedGrid(), "")
	r.db.Conn.Exec(`UPDATE mazes SET status = 'published' WHERE id = $1`, m.Id)

	// 25 игроков; первые 5 прошли с первой попытки (20% успеха -> сложность 4)
	var uids []string
	for i := 0; i < 25; i++ {
		u := r.addUser(fmt.Sprintf("p%02d", i))
		uids = append(uids, u)
		sid := fmt.Sprintf("00000000-0000-0000-0000-%012d", i)
		hash := MazeLayoutHash(m.Grid)
		if _, err := r.db.Conn.Exec(`INSERT INTO maze_sessions (id, maze_id, user_id, monster_id, test, seed, layout_hash) VALUES ($1, $2, $3, $4, false, 1, $5)`, sid, m.Id, u, r.mons[u], hash); err != nil {
			t.Fatal(err)
		}
		cleared := i < 5
		secs := 60.0 + float64(i)
		if _, err := r.db.Conn.Exec(`INSERT INTO maze_runs (session_id, maze_id, monster_id, user_id, layout_hash, test, cleared, seconds, gems, lives_lost, score, frames)
            VALUES ($1, $2, $3, $4, $5, false, $6, $7, 10, 0, 100, 1)`, sid, m.Id, r.mons[u], u, hash, cleared, secs); err != nil {
			t.Fatal(err)
		}
	}
	got, err := r.db.GetMazeFor(context.Background(), m.Id, owner)
	if err != nil {
		t.Fatal(err)
	}
	if got.Difficulty == nil || *got.Difficulty != 4 || got.Plays != 25 || got.Players != 25 || got.TypicalSeconds == nil {
		t.Fatalf("difficulty: %+v", got.Maze)
	}

	// добавим ещё 12 прошедших, чтобы можно было проверить окно вокруг BORF'а из середины списка
	for i := 25; i < 37; i++ {
		u := r.addUser(fmt.Sprintf("p%02d", i))
		sid := fmt.Sprintf("00000000-0000-0000-0000-%012d", i)
		hash := MazeLayoutHash(m.Grid)
		r.db.Conn.Exec(`INSERT INTO maze_sessions (id, maze_id, user_id, monster_id, test, seed, layout_hash) VALUES ($1, $2, $3, $4, false, 1, $5)`, sid, m.Id, u, r.mons[u], hash)
		r.db.Conn.Exec(`INSERT INTO maze_runs (session_id, maze_id, monster_id, user_id, layout_hash, test, cleared, seconds, gems, lives_lost, score, frames)
            VALUES ($1, $2, $3, $4, $5, false, true, $6, 10, 0, 100, 1)`, sid, m.Id, r.mons[u], u, hash, 100.0+float64(i))
	}
	// монстр p36 имеет место 5 + 12 = 17
	me := uids[0]
	_ = me
	var rows []int
	board, err := r.db.MazeLeaderboard(context.Background(), m.Id, r.mons["did:privy:p36"])
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range board.Rows {
		rows = append(rows, row.Rank)
	}
	if fmt.Sprint(rows) != "[1 2 3 15 16 17]" || !board.Rows[len(board.Rows)-1].Me || board.Completed != 17 {
		t.Fatalf("window: %v completed=%d", rows, board.Completed)
	}
	// без монстра в списке: топ-10
	board, _ = r.db.MazeLeaderboard(context.Background(), m.Id, 0)
	if len(board.Rows) != 10 || board.Rows[9].Rank != 10 {
		t.Fatalf("top 10: %d rows", len(board.Rows))
	}
}

func TestMazeScanEndpoint(t *testing.T) {
	r := newMazeRig(t)
	a := r.addUser("alice")

	reply := func(content string) *httptest.Server {
		return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			if req.Header.Get("Authorization") != "Bearer test-token" {
				w.WriteHeader(401)
				return
			}
			var body map[string]any
			json.NewDecoder(req.Body).Decode(&body)
			if body["model"] != mazeScanModel || body["response_format"] == nil {
				w.WriteHeader(400)
				return
			}
			json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]any{"content": content}}}})
		}))
	}
	pngBody := func() (*bytes.Buffer, string) {
		var img bytes.Buffer
		png.Encode(&img, image.NewRGBA(image.Rect(0, 0, 40, 40)))
		var buf bytes.Buffer
		mw := multipart.NewWriter(&buf)
		fw, _ := mw.CreateFormFile("file", "maze.png")
		fw.Write(img.Bytes())
		mw.Close()
		return &buf, mw.FormDataContentType()
	}

	old := mazeScanURL
	defer func() { mazeScanURL = old }()

	// 1) читаемый лист: ok
	grid := demoGrid()
	raw, _ := json.Marshal(map[string]any{"status": "ok", "columns": 15, "rows": 21, "grid": grid, "issues": []any{}})
	s1 := reply(string(raw))
	defer s1.Close()
	mazeScanURL = s1.URL
	buf, ct := pngBody()
	r.lastMultipartType = ct
	var res MazeScan
	if code := r.do(a, "POST", "/api/mazes/scan", buf, &res); code != 200 || res.Status != "ok" || len(res.Grid) != 21 {
		t.Fatalf("ok scan: %d %+v", code, res)
	}

	// 2) знак вопроса: статус пересчитывается в needs_review и клетка попадает в issues
	g2 := demoGrid()
	g2[5] = "W.WWW?W.WWWWW.W"
	raw, _ = json.Marshal(map[string]any{"status": "ok", "columns": 15, "rows": 21, "grid": g2, "issues": []any{}})
	s2 := reply(string(raw))
	defer s2.Close()
	mazeScanURL = s2.URL
	buf, ct = pngBody()
	r.lastMultipartType = ct
	var rawRes struct {
		Status string
		Grid   []string
		Issues []struct {
			Row, Column *int
			Reason      string
		}
	}
	if code := r.do(a, "POST", "/api/mazes/scan", buf, &rawRes); code != 200 || rawRes.Status != "needs_review" || len(rawRes.Issues) != 1 || *rawRes.Issues[0].Row != 6 || *rawRes.Issues[0].Column != 6 {
		t.Fatalf("needs_review scan: %d %+v", code, rawRes)
	}

	// 3) кривая форма сетки: unreadable, пустая сетка
	raw, _ = json.Marshal(map[string]any{"status": "ok", "columns": 15, "rows": 21, "grid": grid[:20], "issues": []any{}})
	s3 := reply(string(raw))
	defer s3.Close()
	mazeScanURL = s3.URL
	buf, ct = pngBody()
	r.lastMultipartType = ct
	if code := r.do(a, "POST", "/api/mazes/scan", buf, &res); code != 200 || res.Status != "unreadable" || len(res.Grid) != 0 || len(res.Issues) == 0 {
		t.Fatalf("unreadable scan: %d %+v", code, res)
	}

	// 4) не картинка
	var badBuf bytes.Buffer
	mw := multipart.NewWriter(&badBuf)
	fw, _ := mw.CreateFormFile("file", "x.txt")
	fw.Write([]byte("not an image"))
	mw.Close()
	r.lastMultipartType = mw.FormDataContentType()
	if code := r.do(a, "POST", "/api/mazes/scan", &badBuf, nil); code != 400 {
		t.Fatalf("non-image: got %d want 400", code)
	}
}

func newTestRand(seed int64) *mrand.Rand { return mrand.New(mrand.NewSource(seed)) }

// демо-лабиринт из спеки (с двумя червоточинами)
var MazeDemoGrid = []string{
	"WWWWWWWWWWWWWWW", "W............XW", "W.WW.WW.WW.WW.W", "W.W...W.W...W.W", "W...W.....W...W",
	"W.WWWWW.WWWWW.W", "W.............W", "W.W..W.W.W..W.W", "W.WWWW.W.WWWW.W", "W......W......W",
	"W....WWWWW....W", "W......W......W", "W.WWWW.W.WWWW.W", "W.W..W.W.W..W.W", "W.............W",
	"W.WWWWW.WWWWW.W", "W...W.....W...W", "W.W...W.W...W.W", "W.WW.WW.WW.WW.W", "WX............W",
	"WWWWWWWWWWWWWWW",
}
