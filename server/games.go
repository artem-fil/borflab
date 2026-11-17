package main // ← поправь на свой package

import (
	"bytes"
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"time"
)

const (
	sessionTTL        = 2 * time.Hour
	sessionsPerMinute = 20
	maxBodyBytes      = 256 << 10
	maxMoves          = 20000
)

// ───────────────────────── реестр игр ─────────────────────────
// Новая игра = одна запись здесь + validate. Миграции не нужны:
// метрики лежат в jsonb, а в SQL попадают только ключи из этого реестра.

type MetricDef struct {
	Key   string
	Label string
	Unit  string // "count" | "seconds"
	Desc  bool   // true — чем больше, тем лучше
}

type GameDef struct {
	Id      string
	Name    string
	Metrics []MetricDef

	validate       func(m map[string]float64, elapsed float64) error
	validateConfig func(m map[string]float64, elapsed float64, cfg DodgeConfig) error
}

var gameList = []*GameDef{
	{
		Id:   "dodge",
		Name: "Dodge",
		Metrics: []MetricDef{
			{Key: "orbs", Label: "Orbs dodged", Unit: "count", Desc: true},
			{Key: "seconds", Label: "Survival time", Unit: "seconds", Desc: true},
		},
		validateConfig: validateDodge,
	},
}

var games = func() map[string]*GameDef {
	m := make(map[string]*GameDef, len(gameList))
	for _, g := range gameList {
		m[g.Id] = g
	}
	return m
}()

func (g *GameDef) metric(key string) *MetricDef {
	for i := range g.Metrics {
		if g.Metrics[i].Key == key {
			return &g.Metrics[i]
		}
	}
	return nil
}

// ───────────────────────── античит: Dodge ─────────────────────────
// Считает по конфигу, с которым была открыта сессия (он сохранён в game_sessions.config),
// поэтому смена баланса в админке не ломает уже идущие забеги.
// Должен повторять логику спавна в клиентском движке (engine.js).

func lerpf(a, b, t float64) float64 { return a + (b-a)*t }

func dodgeDiff(t float64, cfg DodgeConfig) float64 {
	x := math.Min(1, math.Max(0, t/cfg.RampSeconds))
	return 1 - (1-x)*(1-x)
}

// dodgeMaxOrbs — верхняя граница числа увёрнутых орбов за sec секунд игры.
// События спавна идут не чаще минимального интервала; орб засчитывается не раньше
// spawn+travel+hitGrace. Парные орбы случайны (вероятность p по сложности),
// поэтому для них берём матожидание + 5σ — честный игрок не упрётся в потолок.
func dodgeMaxOrbs(sec float64, cfg DodgeConfig) int {
	events, expPairs, variance := 0.0, 0.0, 0.0
	t := cfg.StartDelay
	for {
		d := dodgeDiff(t, cfg)
		travel := lerpf(cfg.Travel[0], cfg.Travel[1], d)
		if t+travel+cfg.HitGrace > sec+0.1 {
			break
		}
		p := math.Max(0, d-cfg.PairStart) * (cfg.PairMaxChance / (1 - cfg.PairStart))
		events++
		expPairs += p
		variance += p * (1 - p)
		t += math.Max(cfg.MinInterval, lerpf(cfg.Interval[0], cfg.Interval[1], d)*(1-cfg.Jitter))
	}
	return int(math.Ceil(events + expPairs + 5*math.Sqrt(variance) + 2))
}

func validateDodge(m map[string]float64, elapsed float64, cfg DodgeConfig) error {
	orbs, sec := m["orbs"], m["seconds"]
	// игровое время не может превышать реальное (dt в движке только режется сверху);
	// эта проверка же ограничивает число итераций цикла в dodgeMaxOrbs
	if sec > elapsed+1.0 {
		return errors.New("run is longer than the session")
	}
	if int(orbs) > dodgeMaxOrbs(sec, cfg) {
		return errors.New("score is not plausible")
	}
	return nil
}

type DodgeConfig struct {
	StartDelay    float64    `json:"startDelay"`
	RampSeconds   float64    `json:"rampSeconds"`
	Travel        [2]float64 `json:"travel"`
	Interval      [2]float64 `json:"interval"`
	MinInterval   float64    `json:"minInterval"`
	Jitter        float64    `json:"jitter"`
	PairStart     float64    `json:"pairStart"`
	PairMaxChance float64    `json:"pairMaxChance"`
	SafeWindow    float64    `json:"safeWindow"`
	HitGrace      float64    `json:"hitGrace"`
	MoveEase      float64    `json:"moveEase"`
	DyingSeconds  float64    `json:"dyingSeconds"`
	MaxDt         float64    `json:"maxDt"`
}

func DefaultDodgeConfig() DodgeConfig {
	return DodgeConfig{
		StartDelay:    1.0,
		RampSeconds:   110,
		Travel:        [2]float64{2.1, 0.9},
		Interval:      [2]float64{1.2, 0.45},
		MinInterval:   0.4,
		Jitter:        0.2,
		PairStart:     0.2,
		PairMaxChance: 0.4,
		SafeWindow:    0.7,
		HitGrace:      0.07,
		MoveEase:      24,
		DyingSeconds:  1.1,
		MaxDt:         0.05,
	}
}

func (c DodgeConfig) Validate() error {
	finite := func(v float64) bool {
		return !math.IsNaN(v) && !math.IsInf(v, 0)
	}

	positive := func(name string, v, max float64) error {
		if !finite(v) || v <= 0 || v > max {
			return fmt.Errorf("%s must be > 0 and <= %v", name, max)
		}
		return nil
	}

	if err := positive("startDelay", c.StartDelay, 10); err != nil {
		return err
	}
	if err := positive("rampSeconds", c.RampSeconds, 600); err != nil {
		return err
	}
	if err := positive("travel[0]", c.Travel[0], 10); err != nil {
		return err
	}
	if err := positive("travel[1]", c.Travel[1], 10); err != nil {
		return err
	}
	if c.Travel[0] < c.Travel[1] {
		return fmt.Errorf("travel[0] must be >= travel[1]")
	}

	if err := positive("interval[0]", c.Interval[0], 10); err != nil {
		return err
	}
	if err := positive("interval[1]", c.Interval[1], 10); err != nil {
		return err
	}
	if c.Interval[0] < c.Interval[1] {
		return fmt.Errorf("interval[0] must be >= interval[1]")
	}

	if err := positive("minInterval", c.MinInterval, 10); err != nil {
		return err
	}
	if c.MinInterval > c.Interval[1] {
		return fmt.Errorf("minInterval must be <= interval[1]")
	}

	if !finite(c.Jitter) || c.Jitter < 0 || c.Jitter > 0.5 {
		return fmt.Errorf("jitter must be between 0 and 0.5")
	}
	if !finite(c.PairStart) || c.PairStart < 0 || c.PairStart >= 1 {
		return fmt.Errorf("pairStart must be in [0, 1)")
	}
	if !finite(c.PairMaxChance) || c.PairMaxChance < 0 || c.PairMaxChance > 1 {
		return fmt.Errorf("pairMaxChance must be in [0, 1]")
	}
	if err := positive("safeWindow", c.SafeWindow, 10); err != nil {
		return err
	}
	if !finite(c.HitGrace) || c.HitGrace < 0 || c.HitGrace > 1 {
		return fmt.Errorf("hitGrace must be between 0 and 1")
	}
	if err := positive("moveEase", c.MoveEase, 100); err != nil {
		return err
	}
	if err := positive("dyingSeconds", c.DyingSeconds, 10); err != nil {
		return err
	}
	if err := positive("maxDt", c.MaxDt, 0.1); err != nil {
		return err
	}

	return nil
}

func DecodeDodgeConfig(raw []byte) (DodgeConfig, error) {
	if len(raw) == 0 || string(raw) == "null" {
		return DodgeConfig{}, fmt.Errorf("dodge config is missing")
	}

	var cfg DodgeConfig

	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()

	if err := decoder.Decode(&cfg); err != nil {
		return DodgeConfig{}, fmt.Errorf("invalid dodge config: %w", err)
	}

	if err := cfg.Validate(); err != nil {
		return DodgeConfig{}, err
	}

	return cfg, nil
}

// ───────────────────────── хелперы ─────────────────────────

var uuidRe = regexp.MustCompile(`^[0-9a-fA-F-]{36}$`)

func pathParam(r *http.Request, name string) string { return Params(r)[name] }

func readJSON(w *Responder, r *http.Request, v any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)
	if err := json.NewDecoder(r.Body).Decode(v); err != nil {
		w.SendBadRequest("invalid json body")
		return false
	}
	return true
}

func noCache(w *Responder) {
	w.Header().Set("Cache-Control", "no-cache, no-store, must-revalidate, max-age=0")
	w.Header().Set("Pragma", "no-cache")
	w.Header().Set("Expires", "0")
}

func validateMetrics(g *GameDef, m map[string]float64) error {
	if len(m) != len(g.Metrics) {
		return errors.New("bad metrics")
	}
	for _, d := range g.Metrics {
		v, ok := m[d.Key]
		if !ok || math.IsNaN(v) || math.IsInf(v, 0) || v < 0 || v > 1e7 {
			return fmt.Errorf("bad metric %q", d.Key)
		}
		switch d.Unit {
		case "count":
			if v != math.Trunc(v) {
				return fmt.Errorf("metric %q must be an integer", d.Key)
			}
		case "seconds":
			m[d.Key] = math.Round(v*100) / 100
		}
	}
	return nil
}

// ───────────────────────── хендлеры ─────────────────────────

// GET /api/games
func (a *api) GetGames(w *Responder, r *http.Request) {
	w.Send(struct{ Games []*GameDef }{Games: gameList})
}

// POST /api/games/:game/sessions   {monster_id}
func (a *api) StartGameSession(w *Responder, r *http.Request) {
	ctx := r.Context()
	claims, _ := Claims(r)

	game := games[pathParam(r, "game")]
	if game == nil {
		w.SendNotFound("unknown game")
		return
	}
	var req struct {
		MonsterId int `json:"monster_id"`
	}
	if !readJSON(w, r, &req) {
		return
	}

	role, err := a.staff.RoleOfClaims(ctx, claims)
	if err != nil {
		a.InternalError(w, err)
		return
	}
	// играть можно своим монстром, а сотрудникам — ещё и демо-монстром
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

	n, err := a.db.CountRecentSessions(ctx, claims.Id, time.Now().Add(-time.Minute))
	if err != nil {
		a.DbError(w, err)
		return
	}
	if n >= sessionsPerMinute {
		w.sendError(http.StatusTooManyRequests, "too many sessions, slow down")
		return
	}

	var b [4]byte
	if _, err := rand.Read(b[:]); err != nil {
		w.SendInternalError()
		return
	}
	seed := int32(binary.BigEndian.Uint32(b[:]) & 0x7fffffff)

	var dodgeConfig DodgeConfig

	if game.Id == "dodge" {
		raw, exists, err := a.db.GetGameConfig(r.Context(), game.Id)
		if err != nil {
			w.SendInternalError()
			return
		}

		if !exists {
			w.SendInternalError()
			return
		}

		dodgeConfig, err = DecodeDodgeConfig(raw)
		if err != nil {
			w.SendInternalError()
			return
		}
	}

	id, err := a.db.CreateGameSession(
		ctx,
		game.Id,
		claims.Id,
		req.MonsterId,
		seed,
		dodgeConfig,
	)
	if err != nil {
		a.DbError(w, err)
		return
	}
	w.SendCreated(struct {
		SessionId string
		Seed      int32
		Config    DodgeConfig
	}{id, seed, dodgeConfig})
}

// POST /api/games/:game/sessions/:id/finish   {metrics:{...}, moves:[[t,dir],...]}
// Сессия сжигается ПЕРЕД валидацией: одна сессия — одна попытка сдать результат.
func (a *api) FinishGameSession(w *Responder, r *http.Request) {
	ctx := r.Context()
	claims, _ := Claims(r)

	game := games[pathParam(r, "game")]
	if game == nil {
		w.SendNotFound("unknown game")
		return
	}
	sid := pathParam(r, "id")
	if !uuidRe.MatchString(sid) {
		w.SendBadRequest("bad session id")
		return
	}
	var req struct {
		Metrics map[string]float64 `json:"metrics"`
		Moves   json.RawMessage    `json:"moves"`
	}
	if !readJSON(w, r, &req) {
		return
	}

	sess, err := a.db.ClaimGameSession(ctx, sid, claims.Id, game.Id)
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
	if err := validateMetrics(game, req.Metrics); err != nil {
		w.SendBadRequest(err.Error())
		return
	}
	var validationErr error

	if game.validateConfig != nil {
		validationErr = game.validateConfig(
			req.Metrics,
			sess.Elapsed,
			sess.Config,
		)
	} else if game.validate != nil {
		validationErr = game.validate(req.Metrics, sess.Elapsed)
	} else {
		validationErr = fmt.Errorf("game validator is not configured")
	}

	if validationErr != nil {
		w.SendBadRequest(validationErr.Error())
		return
	}

	var moves json.RawMessage
	if len(req.Moves) > 0 && string(req.Moves) != "null" {
		var mv [][2]int
		if json.Unmarshal(req.Moves, &mv) != nil || len(mv) > maxMoves {
			w.SendBadRequest("bad moves")
			return
		}
		moves = req.Moves
	}

	primary := game.Metrics[0]
	prev, had, err := a.db.BestMetric(ctx, game.Id, sess.MonsterId, primary.Key, primary.Desc)
	if err != nil {
		a.DbError(w, err)
		return
	}
	v := req.Metrics[primary.Key]
	record := !had || (primary.Desc && v > prev) || (!primary.Desc && v < prev)

	if err := a.db.InsertGameRun(ctx, sid, game.Id, sess.MonsterId, claims.Id, req.Metrics, moves); err != nil {
		a.DbError(w, err)
		return
	}

	rank, total, _, _, err := a.db.SelectMonsterRank(ctx, game, primary.Key, sess.MonsterId, time.Unix(0, 0).UTC())
	if err != nil {
		a.DbError(w, err)
		return
	}
	w.Send(struct {
		Record bool
		Rank   int
		Total  int
	}{record, rank, total})
}

// GET /api/games/stats?monster_id=   — рекорд и место монстра (all-time) по каждой игре
func (a *api) GetGameStats(w *Responder, r *http.Request) {
	noCache(w)
	ctx := r.Context()
	claims, _ := Claims(r)

	monsterId := ParseInt(r.URL.Query().Get("monster_id"), 0, 0, 1<<30)
	if monsterId == 0 {
		w.SendBadRequest("monster_id is required")
		return
	}
	role, err := a.staff.RoleOfClaims(ctx, claims)
	if err != nil {
		a.InternalError(w, err)
		return
	}
	found, _, err := a.db.MonsterPlayState(ctx, claims.Id, monsterId, role.IsStaff())
	if err != nil {
		a.DbError(w, err)
		return
	}
	if !found {
		w.SendNotFound("monster not found")
		return
	}

	type stat struct {
		Rank    int
		Total   int
		Primary string
		Metrics map[string]float64
	}
	out := map[string]stat{}
	for _, g := range gameList {
		rank, total, metrics, found, err := a.db.SelectMonsterRank(ctx, g, g.Metrics[0].Key, monsterId, time.Unix(0, 0).UTC())
		if err != nil {
			a.DbError(w, err)
			return
		}
		if found {
			out[g.Id] = stat{rank, total, g.Metrics[0].Key, metrics}
		}
	}
	w.Send(struct{ Stats map[string]stat }{out})
}

// В games.go УДАЛИ: функцию periodStart и старый GetLeaderboard — они заменены ниже.

var farFuture = time.Date(3000, 1, 1, 0, 0, 0, 0, time.UTC)

// Границы календарного периода (UTC), содержащего момент at: [start, end).
// "all" → [epoch, farFuture).
func periodBounds(period string, at time.Time) (start, end time.Time, ok bool) {
	at = at.UTC()
	switch period {
	case "day":
		start = time.Date(
			at.Year(), at.Month(), at.Day(),
			0, 0, 0, 0,
			time.UTC,
		)
		end = start.AddDate(0, 0, 1)
	case "week":
		off := (int(at.Weekday()) + 6) % 7 // понедельник = 0
		start = time.Date(at.Year(), at.Month(), at.Day()-off, 0, 0, 0, 0, time.UTC)
		end = start.AddDate(0, 0, 7)
	case "month":
		start = time.Date(at.Year(), at.Month(), 1, 0, 0, 0, 0, time.UTC)
		end = start.AddDate(0, 1, 0)
	case "year":
		start = time.Date(at.Year(), 1, 1, 0, 0, 0, 0, time.UTC)
		end = start.AddDate(1, 0, 0)
	case "all":
		return time.Unix(0, 0).UTC(), farFuture, true
	default:
		return start, end, false
	}
	return start, end, true
}

// GET /api/games/:game/leaderboard?period=&metric=&monster_id=&size=&at=YYYY-MM-DD
// at — любая дата внутри нужного периода; без at — текущий период.
func (a *api) GetLeaderboard(w *Responder, r *http.Request) {
	noCache(w)
	ctx := r.Context()
	claims, _ := Claims(r)

	game := games[pathParam(r, "game")]
	if game == nil {
		w.SendNotFound("unknown game")
		return
	}
	q := r.URL.Query()

	period := q.Get("period")
	if period == "" {
		period = "week"
	}
	metric := q.Get("metric")
	if metric == "" {
		metric = game.Metrics[0].Key
	}
	if game.metric(metric) == nil {
		w.SendBadRequest("unknown metric")
		return
	}

	now := time.Now().UTC()
	at := now
	if s := q.Get("at"); s != "" && period != "all" {
		t, err := time.Parse("2006-01-02", s)
		if err != nil {
			w.SendBadRequest("bad at, expected YYYY-MM-DD")
			return
		}
		if t.After(now) {
			t = now
		}
		at = t
	}
	start, end, ok := periodBounds(period, at)
	if !ok {
		w.SendBadRequest("unknown period")
		return
	}

	monsterId := ParseInt(q.Get("monster_id"), 0, 0, 1<<30)
	win := Window{Full: 20, Head: 5, Neighbors: 3}
	if q.Get("size") == "compact" {
		win = Window{Full: 8, Head: 3, Neighbors: 1}
	}

	res, err := a.db.SelectLeaderboard(ctx, game, metric, start, end, monsterId, claims.Id, win)
	if err != nil {
		a.DbError(w, err)
		return
	}
	if res.Rows == nil {
		res.Rows = []LBRow{}
	}

	hasPrev := false
	var endPtr *time.Time
	current := true
	if period != "all" {
		if hasPrev, err = a.db.HasRunsBefore(ctx, game.Id, start); err != nil {
			a.DbError(w, err)
			return
		}
		endPtr = &end
		current = end.After(now)
	}

	w.Send(struct {
		Game    string
		Period  string
		Metric  string
		Start   time.Time
		End     *time.Time // nil для "all"
		Current bool       // период ещё идёт
		HasPrev bool
		Total   int
		MyRank  int
		Rows    []LBRow
	}{game.Id, period, metric, start, endPtr, current, hasPrev, res.Total, res.MyRank, res.Rows})
}

// GET /api/games/:game/history?period=day|week|month|year&metric=&year=2024
// Чемпион каждого периода. Для period=year параметр year игнорируется (отдаются все годы).
func (a *api) GetLeaderboardHistory(w *Responder, r *http.Request) {
	noCache(w)
	ctx := r.Context()

	game := games[pathParam(r, "game")]
	if game == nil {
		w.SendNotFound("unknown game")
		return
	}
	q := r.URL.Query()

	period := q.Get("period")
	if period != "day" && period != "week" && period != "month" && period != "year" {
		w.SendBadRequest("period must be day, week, month or year")
		return
	}
	metric := q.Get("metric")
	if metric == "" {
		metric = game.Metrics[0].Key
	}
	if game.metric(metric) == nil {
		w.SendBadRequest("unknown metric")
		return
	}

	years, err := a.db.RunYears(ctx, game.Id)
	if err != nil {
		a.DbError(w, err)
		return
	}
	year := ParseInt(q.Get("year"), 0, 0, 3000)
	if year == 0 && len(years) > 0 {
		year = years[0]
	}

	from, to := time.Unix(0, 0).UTC(), farFuture
	if period != "year" {
		if year == 0 { // забегов нет вообще
			w.Send(struct {
				Game, Period, Metric string
				Year                 int
				Years                []int
				Entries              []HistoryEntry
			}{game.Id, period, metric, 0, years, []HistoryEntry{}})
			return
		}
		from = time.Date(year, 1, 1, 0, 0, 0, 0, time.UTC)
		to = time.Date(year+1, 1, 1, 0, 0, 0, 0, time.UTC)
	}

	entries, err := a.db.SelectPeriodChampions(ctx, game, metric, period, from, to)
	if err != nil {
		a.DbError(w, err)
		return
	}
	w.Send(struct {
		Game, Period, Metric string
		Year                 int
		Years                []int
		Entries              []HistoryEntry
	}{game.Id, period, metric, year, years, entries})
}
