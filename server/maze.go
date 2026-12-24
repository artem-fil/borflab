package main

import (
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"time"
)

// BORF Maze: лабиринты, сессии, проверка забегов, лидерборд. Контракт: см. maze_contract.md.

const (
	maxMazeBodyBytes = 1 << 20
	maxMazeMoves     = 50000
	mazeClockSlack   = 5.0 // сек: симуляция не может быть длиннее реального времени сессии
)

func readMazeJSON(w *Responder, r *http.Request, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maxMazeBodyBytes)
	if err := json.NewDecoder(r.Body).Decode(v); err != nil {
		w.SendBadRequest("invalid json body")
		return false
	}
	return true
}

func mazeIDParam(w *Responder, r *http.Request) (int, bool) {
	id := ParseInt(pathParam(r, "id"), 0, 0, 1<<30)
	if id == 0 {
		w.SendBadRequest("bad maze id")
		return 0, false
	}
	return id, true
}

// ошибки доменного слоя -> HTTP. false = ошибка не доменная.
func (a *api) mazeError(w *Responder, err error) bool {
	switch {
	case errors.Is(err, ErrMazeNotFound):
		w.SendNotFound("maze not found")
	case errors.Is(err, ErrMazeDuplicate), errors.Is(err, ErrMazeLimit), errors.Is(err, ErrMazePublished), errors.Is(err, ErrMazeNotReady):
		w.sendError(http.StatusConflict, err.Error())
	default:
		return false
	}
	return true
}

func (a *api) GetMazes(w *Responder, r *http.Request) {
	claims, _ := Claims(r)
	q := r.URL.Query()
	scope := "community"
	if q.Get("scope") == "mine" {
		scope = "mine"
	}
	limit := ParseInt(q.Get("limit"), 20, 1, 50)
	page := ParseInt(q.Get("page"), 1, 1, 100000)
	exclude := ParseInt(q.Get("exclude"), 0, 0, 1<<30)
	mazes, total, err := a.db.ListMazes(r.Context(), claims.Id, scope, limit, (page-1)*limit, q.Get("random") == "1", exclude)
	if err != nil {
		a.DbError(w, err)
		return
	}
	noCache(w)
	w.Send(struct {
		Mazes []Maze
		Total int
	}{mazes, total})
}

func (a *api) GetMazeMe(w *Responder, r *http.Request) {
	claims, _ := Claims(r)
	p, err := a.db.MazeProfileOf(r.Context(), claims.Id)
	if err != nil {
		a.DbError(w, err)
		return
	}
	noCache(w)
	w.Send(p)
}

type mazeBody struct {
	Grid  []string `json:"grid"`
	Title string   `json:"title"`
}

// prepareMazeBody: нормализация (закрытые функции -> пол) и структурная проверка.
func (a *api) prepareMazeBody(w *Responder, r *http.Request, userID string) (*mazeBody, bool) {
	var req mazeBody
	if !readMazeJSON(w, r, &req) {
		return nil, false
	}
	n, err := a.db.CountUserMazes(r.Context(), userID)
	if err != nil {
		a.DbError(w, err)
		return nil, false
	}
	grid, err := NormalizeMazeGrid(req.Grid, MazeUnlocksFor(n))
	if err != nil {
		w.sendError(http.StatusUnprocessableEntity, err.Error())
		return nil, false
	}
	if err := ValidateMazeGrid(grid); err != nil {
		w.sendError(http.StatusUnprocessableEntity, err.Error())
		return nil, false
	}
	req.Grid = grid
	req.Title = CleanMazeTitle(req.Title)
	return &req, true
}

func (a *api) CreateMaze(w *Responder, r *http.Request) {
	claims, _ := Claims(r)
	req, ok := a.prepareMazeBody(w, r, claims.Id)
	if !ok {
		return
	}
	id, err := a.db.CreateMaze(r.Context(), claims.Id, req.Grid, req.Title)
	if err != nil {
		if !a.mazeError(w, err) {
			a.DbError(w, err)
		}
		return
	}
	m, err := a.db.GetMazeFor(r.Context(), id, claims.Id)
	if err != nil {
		a.DbError(w, err)
		return
	}
	w.SendCreated(struct{ Maze Maze }{m.Maze})
}

func (a *api) UpdateMaze(w *Responder, r *http.Request) {
	claims, _ := Claims(r)
	id, ok := mazeIDParam(w, r)
	if !ok {
		return
	}
	req, ok := a.prepareMazeBody(w, r, claims.Id)
	if !ok {
		return
	}
	if err := a.db.UpdateMaze(r.Context(), claims.Id, id, req.Grid, req.Title); err != nil {
		if !a.mazeError(w, err) {
			a.DbError(w, err)
		}
		return
	}
	m, err := a.db.GetMazeFor(r.Context(), id, claims.Id)
	if err != nil {
		a.DbError(w, err)
		return
	}
	w.Send(struct{ Maze Maze }{m.Maze})
}

func (a *api) PublishMaze(w *Responder, r *http.Request) {
	claims, _ := Claims(r)
	id, ok := mazeIDParam(w, r)
	if !ok {
		return
	}
	if err := a.db.PublishMaze(r.Context(), claims.Id, id); err != nil {
		if !a.mazeError(w, err) {
			a.DbError(w, err)
		}
		return
	}
	m, err := a.db.GetMazeFor(r.Context(), id, claims.Id)
	if err != nil {
		a.DbError(w, err)
		return
	}
	w.Send(struct{ Maze Maze }{m.Maze})
}

// ───────────────────────── сессии ─────────────────────────

func (a *api) StartMazeSession(w *Responder, r *http.Request) {
	ctx := r.Context()
	claims, _ := Claims(r)
	mazeID, ok := mazeIDParam(w, r)
	if !ok {
		return
	}
	var req struct {
		MonsterId int  `json:"monster_id"`
		Test      bool `json:"test"`
	}
	if !readJSON(w, r, &req) {
		return
	}

	role, err := a.staff.RoleOfClaims(ctx, claims)
	if err != nil {
		a.InternalError(w, err)
		return
	}
	found, ready, err := a.db.MonsterPlayState(ctx, claims.Id, req.MonsterId, role.IsStaff())
	if err != nil {
		a.DbError(w, err)
		return
	}
	if !found {
		w.SendNotFound("monster not found")
		return
	}
	if !ready {
		w.sendError(http.StatusConflict, "monster is not ready yet")
		return
	}

	m, err := a.db.GetMazeFor(ctx, mazeID, claims.Id)
	if err != nil {
		if !a.mazeError(w, err) {
			a.DbError(w, err)
		}
		return
	}
	mine := m.OwnerId == claims.Id
	switch {
	case req.Test && (!mine || m.Status == "published"):
		w.SendForbidden("test runs are only for your own unpublished mazes")
		return
	case !req.Test && m.Status != "published":
		w.SendForbidden("this maze is not published")
		return
	}

	n, err := a.db.CountRecentMazeSessions(ctx, claims.Id, time.Now().Add(-time.Minute))
	if err != nil {
		a.DbError(w, err)
		return
	}
	if n >= sessionsPerMinute {
		w.sendError(http.StatusTooManyRequests, "too many sessions, slow down")
		return
	}

	chasers, err := a.db.PickMazeChasers(ctx, claims.Id, req.MonsterId, 3)
	if err != nil {
		a.DbError(w, err)
		return
	}
	ids := make([]int, 0, len(chasers))
	for _, c := range chasers {
		ids = append(ids, c.MonsterId)
	}

	var b [4]byte
	if _, err := rand.Read(b[:]); err != nil {
		w.SendInternalError()
		return
	}
	seed := int32(binary.BigEndian.Uint32(b[:]) & 0x7fffffff)

	sid, err := a.db.CreateMazeSession(ctx, mazeID, claims.Id, req.MonsterId, req.Test, seed, m.LayoutHash, ids)
	if err != nil {
		a.DbError(w, err)
		return
	}
	created, err := a.db.CountUserMazes(ctx, claims.Id)
	if err != nil {
		a.DbError(w, err)
		return
	}
	un := MazeUnlocksFor(created)
	noCache(w)
	w.SendCreated(struct {
		SessionId string
		Seed      int32
		Chasers   []MazeChaser
		Unlocks   struct{ Boost, Freeze bool }
	}{sid, seed, chasers, struct{ Boost, Freeze bool }{un.Boost, un.Freeze}})
}

// validMazeMoves: кадры не убывают, направления 0..3.
func validMazeMoves(moves []MazeMove, frames int) bool {
	last := 0
	for _, m := range moves {
		if m.F < last || m.F >= frames || m.D < 0 || m.D > 3 {
			return false
		}
		last = m.F
	}
	return true
}

func (a *api) FinishMazeSession(w *Responder, r *http.Request) {
	ctx := r.Context()
	claims, _ := Claims(r)
	mazeID, ok := mazeIDParam(w, r)
	if !ok {
		return
	}
	sid := pathParam(r, "sid")
	if !uuidRe.MatchString(sid) {
		w.SendBadRequest("bad session id")
		return
	}
	var req struct {
		Result  string     `json:"result"`
		Seconds float64    `json:"seconds"`
		Frames  int        `json:"frames"`
		Moves   []MazeMove `json:"moves"`
	}
	if !readMazeJSON(w, r, &req) {
		return
	}
	if (req.Result != "cleared" && req.Result != "failed") || req.Frames < 1 || req.Frames > mazeMaxFrames ||
		len(req.Moves) > maxMazeMoves || !validMazeMoves(req.Moves, req.Frames) {
		w.SendBadRequest("bad run")
		return
	}

	// сессия сгорает при первой же попытке завершить: подбирать результат повторами нельзя
	sess, err := a.db.ClaimMazeSession(ctx, sid, claims.Id, mazeID)
	if err != nil {
		a.DbError(w, err)
		return
	}
	if sess == nil {
		w.SendBadRequest("session not found or already finished")
		return
	}
	if sess.Elapsed > sessionTTL.Seconds() {
		w.SendBadRequest("session expired")
		return
	}
	m, err := a.db.GetMazeFor(ctx, mazeID, claims.Id)
	if err != nil {
		if !a.mazeError(w, err) {
			a.DbError(w, err)
		}
		return
	}
	if m.LayoutHash != sess.LayoutHash {
		w.sendError(http.StatusConflict, "the maze was changed during the run")
		return
	}

	rep, err := ReplayMaze(m.Grid, sess.Seed, req.Moves)
	if err != nil {
		a.InternalError(w, err)
		return
	}
	switch {
	case rep.Result == "running", rep.Result != req.Result, rep.Frames != req.Frames:
		w.SendBadRequest("run could not be verified")
		return
	case math.Abs(rep.Seconds-req.Seconds) > 0.011:
		w.SendBadRequest("run could not be verified")
		return
	case rep.Seconds > sess.Elapsed+mazeClockSlack:
		w.SendBadRequest("run is longer than the session")
		return
	}
	cleared := rep.Result == "cleared"
	score := MazeScore(rep.Gems, rep.Seconds, cleared)

	record := false
	if cleared && !sess.Test {
		prev, had, err := a.db.MazeRecordSeconds(ctx, mazeID)
		if err != nil {
			a.DbError(w, err)
			return
		}
		record = !had || rep.Seconds < prev
	}
	movesJSON, _ := json.Marshal(req.Moves)
	if err := a.db.InsertMazeRun(ctx, MazeRunIn{
		SessionId: sid, UserId: claims.Id, Hash: sess.LayoutHash, MazeId: mazeID, MonsterId: sess.MonsterId,
		Test: sess.Test, Cleared: cleared, Seconds: rep.Seconds, Gems: rep.Gems, LivesLost: rep.LivesLost,
		Score: score, Frames: rep.Frames, Moves: movesJSON,
	}); err != nil {
		a.DbError(w, err)
		return
	}

	status := m.Status
	if cleared && sess.Test {
		if status, err = a.db.MarkMazeReady(ctx, mazeID, sess.LayoutHash); err != nil {
			a.DbError(w, err)
			return
		}
	}
	var best *float64
	if v, had, err := a.db.MazePersonalBest(ctx, mazeID, claims.Id, sess.Test); err != nil {
		a.DbError(w, err)
		return
	} else if had {
		best = &v
	}
	rank, total := 0, 0
	if cleared && !sess.Test {
		if rank, total, err = a.db.MonsterMazeRank(ctx, mazeID, sess.MonsterId); err != nil {
			a.DbError(w, err)
			return
		}
	}
	done, err := a.db.MazesCompletedBy(ctx, claims.Id)
	if err != nil {
		a.DbError(w, err)
		return
	}
	w.Send(struct {
		Record         bool
		Rank           int
		Total          int
		Best           *float64
		Score          int
		MazeStatus     string
		MazesCompleted int
		Seconds        float64
		Gems           int
		TotalGems      int
		LivesLost      int
	}{record, rank, total, best, score, status, done, rep.Seconds, rep.Gems, rep.TotalGems, rep.LivesLost})
}

func (a *api) GetMazeLeaderboard(w *Responder, r *http.Request) {
	claims, _ := Claims(r)
	id, ok := mazeIDParam(w, r)
	if !ok {
		return
	}
	if _, err := a.db.GetMazeFor(r.Context(), id, claims.Id); err != nil {
		if !a.mazeError(w, err) {
			a.DbError(w, err)
		}
		return
	}
	monsterID := ParseInt(r.URL.Query().Get("monster_id"), 0, 0, 1<<30)
	b, err := a.db.MazeLeaderboard(r.Context(), id, monsterID)
	if err != nil {
		a.DbError(w, err)
		return
	}
	noCache(w)
	w.Send(b)
}
