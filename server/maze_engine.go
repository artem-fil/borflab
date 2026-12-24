package main

import (
	"fmt"
	"math"
)

// Порт клиентского движка (mazeEngine.js) для проверки забегов на сервере.
// Поведение должно совпадать с JS побитово: тот же порядок операций с float64,
// тот же mulberry32, тот же порядок вызовов rng. Любая правка здесь = правка там
// (и перегенерация testdata/maze_replay_vectors.json, см. maze_test.go).

const (
	mazeCols = 15
	mazeRows = 21

	// 1/60 с, как STEP в JS. Константа вычисляется точно и округляется один раз.
	mazeStep float64 = 1.0 / 60.0

	mazeBaseSpeed = 5.2 // клеток/сек
	mazeMaxFrames = 60 * 60 * 30
	// насколько далеко за центром клетки ещё принимается поворот; = 0.4 в mazeEngine.js
	mazeCorner = 0.4
)

var mazeDX = [4]int{0, 1, 0, -1}
var mazeDY = [4]int{-1, 0, 1, 0}

func mazeOpp(d int) int { return (d + 2) & 3 }

// jsRound повторяет Math.round: округление к +inf на половинке.
func jsRound(v float64) float64 {
	f := math.Floor(v)
	if v-f >= 0.5 {
		return f + 1
	}
	return f
}

// mulberry32 — тот же генератор, что в клиенте.
func mulberry32(seed uint32) func() float64 {
	a := seed
	return func() float64 {
		a += 0x6d2b79f5
		t := a
		t = (t ^ (t >> 15)) * (t | 1)
		t ^= t + (t^(t>>7))*(t|61)
		return float64(t^(t>>14)) / 4294967296.0
	}
}

type mazeMover struct {
	c, r, d int
	t       float64
	want    int
	face    int
	lock    int
	// только у охотников
	mode  string
	last  *[2]int // {c, r}
	lostT float64
}

type mazeCell struct{ c, r int }

type MazeGame struct {
	cols, rows int
	cells      [][]byte // 'W' или '.'
	worms      []mazeCell
	pickupInit map[int]string
	playable   bool
	starts     struct {
		runner  mazeCell
		chasers [3]mazeCell
	}
	gemList    []int
	totalGems  int
	reachCount int

	rng   func() float64
	speed float64

	lives     int
	collected int
	time      float64
	status    string // playing | caught | failed | cleared
	gems      map[int]bool
	pickups   map[int]string
	freezeT   float64
	boostT    float64
	runner    *mazeMover
	chasers   []*mazeMover
}

// NewMazeGame строит игру из строк сетки. Коды: W . X ▢ ◯ (? считается полом).
// Открытые функции игрока на проигрыше не фильтруются: ограничение действует при рисовании, не при игре.
func NewMazeGame(rows []string, rng func() float64) *MazeGame {
	g := &MazeGame{rng: rng, speed: mazeBaseSpeed, pickupInit: map[int]string{}}
	g.rows = len(rows)
	g.cols = len([]rune(rows[0]))
	g.cells = make([][]byte, g.rows)
	for r, row := range rows {
		g.cells[r] = make([]byte, g.cols)
		for c, ch := range []rune(row) {
			switch ch {
			case 'W':
				g.cells[r][c] = 'W'
				continue
			case 'X':
				g.worms = append(g.worms, mazeCell{c, r})
			case '▢':
				g.pickupInit[r*g.cols+c] = "freeze"
			case '◯':
				g.pickupInit[r*g.cols+c] = "boost"
			}
			g.cells[r][c] = '.'
		}
	}
	if len(g.worms) != 2 {
		g.worms = nil
	}

	near := func(tx, ty int) (mazeCell, bool) {
		var best mazeCell
		found := false
		bd := 1 << 30
		for r := 0; r < g.rows; r++ {
			for c := 0; c < g.cols; c++ {
				if !g.isOpen(c, r) || g.wormAt(c, r) >= 0 {
					continue
				}
				d := (c-tx)*(c-tx) + (r-ty)*(r-ty)
				if d < bd {
					bd, best, found = d, mazeCell{c, r}, true
				}
			}
		}
		return best, found
	}
	W, H := g.cols-1, g.rows-1
	runner, ok := near(0, 0)
	g.playable = ok
	g.gems = map[int]bool{}
	if !ok {
		return g
	}
	g.starts.runner = runner
	for i, p := range [3][2]int{{W, 0}, {0, H}, {W, H}} {
		c, _ := near(p[0], p[1])
		g.starts.chasers[i] = c
	}

	// гемы только на достижимых клетках
	seen := map[int]bool{runner.r*g.cols + runner.c: true}
	order := []int{runner.r*g.cols + runner.c}
	q := []mazeCell{runner}
	for len(q) > 0 {
		n := q[0]
		q = q[1:]
		var nb []mazeCell
		for d := 0; d < 4; d++ {
			if g.canGo(n.c, n.r, d) {
				nb = append(nb, mazeCell{n.c + mazeDX[d], n.r + mazeDY[d]})
			}
		}
		if w := g.wormAt(n.c, n.r); w >= 0 {
			nb = append(nb, g.worms[1-w])
		}
		for _, m := range nb {
			k := m.r*g.cols + m.c
			if !seen[k] {
				seen[k] = true
				order = append(order, k)
				q = append(q, m)
			}
		}
	}
	g.reachCount = len(seen)
	for _, k := range order {
		c, r := k%g.cols, k/g.cols
		if g.wormAt(c, r) < 0 && !(c == runner.c && r == runner.r) {
			g.gemList = append(g.gemList, k)
		}
	}
	g.totalGems = len(g.gemList)
	g.reset()
	return g
}

func (g *MazeGame) reset() {
	g.lives = 3
	g.collected = 0
	g.time = 0
	g.status = "playing"
	g.gems = map[int]bool{}
	for _, k := range g.gemList {
		g.gems[k] = true
	}
	g.pickups = map[int]string{}
	for k, v := range g.pickupInit {
		g.pickups[k] = v
	}
	g.placeAll()
}

func (g *MazeGame) resume() {
	g.status = "playing"
	g.freezeT, g.boostT = 0, 0
	g.placeAll()
}

func newMover(s mazeCell) *mazeMover {
	return &mazeMover{c: s.c, r: s.r, d: -1, want: -1, lock: -1}
}

func (g *MazeGame) placeAll() {
	g.runner = newMover(g.starts.runner)
	g.chasers = g.chasers[:0]
	for _, s := range g.starts.chasers {
		m := newMover(s)
		m.mode = "search"
		g.chasers = append(g.chasers, m)
	}
}

func (g *MazeGame) isOpen(c, r int) bool {
	return c >= 0 && r >= 0 && c < g.cols && r < g.rows && g.cells[r][c] != 'W'
}
func (g *MazeGame) canGo(c, r, d int) bool { return g.isOpen(c+mazeDX[d], r+mazeDY[d]) }
func (g *MazeGame) wormAt(c, r int) int {
	for i, w := range g.worms {
		if w.c == c && w.r == r {
			return i
		}
	}
	return -1
}

func (g *MazeGame) pos(m *mazeMover) (float64, float64) {
	x := float64(m.c) + 0.5
	y := float64(m.r) + 0.5
	if m.d >= 0 {
		x = float64(x + float64(float64(mazeDX[m.d])*m.t))
		y = float64(y + float64(float64(mazeDY[m.d])*m.t))
	}
	return x, y
}

func (g *MazeGame) Turn(d int) {
	if g.status == "playing" {
		g.runner.want = d
	}
}

func (g *MazeGame) step(m *mazeMover, dist float64, onArrive func(*mazeMover)) {
	guard := 0
	for dist > 1e-6 && guard < 12 {
		guard++
		if m.d < 0 {
			if m.want >= 0 && g.canGo(m.c, m.r, m.want) {
				m.d, m.face, m.t, m.want = m.want, m.want, 0, -1
			} else {
				break
			}
		}
		if m.want >= 0 && m.want == mazeOpp(m.d) && (m.t > 0 || g.canGo(m.c, m.r, m.want)) {
			if m.t > 0 {
				m.c += mazeDX[m.d]
				m.r += mazeDY[m.d]
				m.t = 1 - m.t
			}
			m.d = m.want
			m.face = m.d
			m.want = -1
		}
		// запоздалый поворот: только что проехали перекрёсток (только бегун, не охотники)
		if m == g.runner && m.t <= mazeCorner && m.want >= 0 && m.want != m.d && g.canGo(m.c, m.r, m.want) {
			m.d = m.want
			m.face = m.d
			m.want = -1
		}
		need := 1 - m.t
		if dist < need {
			m.t += dist
			dist = 0
		} else {
			dist -= need
			m.c += mazeDX[m.d]
			m.r += mazeDY[m.d]
			m.t = 0
			onArrive(m)
			if m.want >= 0 && g.canGo(m.c, m.r, m.want) {
				m.d = m.want
				m.face = m.d
				m.want = -1
			} else if !g.canGo(m.c, m.r, m.d) {
				m.d = -1
			}
		}
	}
}

func (g *MazeGame) runnerArrive(m *mazeMover) {
	k := m.r*g.cols + m.c
	if g.gems[k] {
		delete(g.gems, k)
		g.collected++
	}
	if p, ok := g.pickups[k]; ok {
		delete(g.pickups, k)
		if p == "freeze" {
			g.freezeT = 5
		} else {
			g.boostT = 5
		}
	}
	if len(g.worms) > 0 {
		w := g.wormAt(m.c, m.r)
		if w < 0 {
			m.lock = -1
		} else if m.lock != w {
			o := g.worms[1-w]
			m.c, m.r = o.c, o.r
			m.lock = 1 - w
		}
	}
}

func (g *MazeGame) firstStep(c, r, tc, tr int) int {
	type node struct{ c, r, first int }
	prev := map[int]bool{r*g.cols + c: true}
	q := []node{{c, r, -1}}
	for len(q) > 0 {
		n := q[0]
		q = q[1:]
		if n.c == tc && n.r == tr {
			return n.first
		}
		for d := 0; d < 4; d++ {
			if !g.canGo(n.c, n.r, d) {
				continue
			}
			nc, nr := n.c+mazeDX[d], n.r+mazeDY[d]
			k := nr*g.cols + nc
			if prev[k] {
				continue
			}
			prev[k] = true
			f := n.first
			if f < 0 {
				f = d
			}
			q = append(q, node{nc, nr, f})
		}
	}
	return -1
}

func (g *MazeGame) think(m *mazeMover) {
	if m.mode == "pursue" {
		return
	}
	var opts []int
	for d := 0; d < 4; d++ {
		if g.canGo(m.c, m.r, d) {
			opts = append(opts, d)
		}
	}
	if len(opts) == 0 {
		m.want = -1
		return
	}
	if m.mode == "lost" && m.last != nil {
		if m.c == m.last[0] && m.r == m.last[1] {
			m.mode = "search"
		} else {
			d := g.firstStep(m.c, m.r, m.last[0], m.last[1])
			if d >= 0 {
				m.want = d
				return
			}
			m.mode = "search"
		}
	}
	pool := opts
	if m.d >= 0 {
		var fwd []int
		for _, d := range opts {
			if d != mazeOpp(m.d) {
				fwd = append(fwd, d)
			}
		}
		if len(fwd) > 0 {
			pool = fwd
		}
	}
	has := false
	for _, d := range pool {
		if d == m.d {
			has = true
		}
	}
	if m.d >= 0 && has && g.rng() < 0.5 {
		m.want = m.d
	} else {
		m.want = pool[int(math.Floor(g.rng()*float64(len(pool))))]
	}
}

// видит бегуна по прямому коридору до 6 клеток; возвращает направление и клетку бегуна
func (g *MazeGame) sight(m *mazeMover) (int, mazeCell, bool) {
	cell := func(x, y float64) mazeCell {
		return mazeCell{int(jsRound(x - 0.5)), int(jsRound(y - 0.5))}
	}
	ax, ay := g.pos(m)
	bx, by := g.pos(g.runner)
	a, b := cell(ax, ay), cell(bx, by)
	var d, n int
	switch {
	case a.c == b.c && a.r != b.r:
		if b.r < a.r {
			d = 0
		} else {
			d = 2
		}
		n = mazeAbs(b.r - a.r)
	case a.r == b.r && a.c != b.c:
		if b.c > a.c {
			d = 1
		} else {
			d = 3
		}
		n = mazeAbs(b.c - a.c)
	default:
		return 0, mazeCell{}, false
	}
	if n > 6 {
		return 0, mazeCell{}, false
	}
	for i := 1; i <= n; i++ {
		if !g.isOpen(a.c+mazeDX[d]*i, a.r+mazeDY[d]*i) {
			return 0, mazeCell{}, false
		}
	}
	return d, b, true
}

func mazeAbs(v int) int {
	if v < 0 {
		return -v
	}
	return v
}

func (g *MazeGame) Update(dt float64) {
	if g.status != "playing" || g.runner == nil {
		return
	}
	g.time += dt
	g.freezeT = math.Max(0, g.freezeT-dt)
	g.boostT = math.Max(0, g.boostT-dt)
	rk := 1.0
	if g.boostT > 0 {
		rk = 2
	}
	g.step(g.runner, float64(float64(g.speed*rk)*dt), g.runnerArrive)

	ck := 1.0
	if g.freezeT > 0 {
		ck = 0.5
	}
	cs := float64(float64(g.speed*ck) * dt)
	for _, ch := range g.chasers {
		if d, cell, ok := g.sight(ch); ok {
			ch.mode = "pursue"
			ch.last = &[2]int{cell.c, cell.r}
			ch.lostT = 0
			ch.want = d
		} else if ch.mode == "pursue" {
			ch.mode = "lost"
			ch.lostT = 0
		} else if ch.mode == "lost" {
			ch.lostT += dt
			if ch.lostT > 4 {
				ch.mode = "search"
			}
		}
		if ch.d < 0 {
			g.think(ch)
		}
		g.step(ch, cs, g.think)
	}

	rx, ry := g.pos(g.runner)
	for _, ch := range g.chasers {
		cx, cy := g.pos(ch)
		ddx := rx - cx
		ddy := ry - cy
		if float64(ddx*ddx)+float64(ddy*ddy) < 0.36 {
			g.lives--
			if g.lives > 0 {
				g.status = "caught"
			} else {
				g.status = "failed"
			}
			return
		}
	}
	if len(g.gems) == 0 {
		g.status = "cleared"
	}
}

// ───────────────────────── переигровка ─────────────────────────

type MazeMove struct {
	F int `json:"f"`
	D int `json:"d"`
}

type MazeReplay struct {
	Result    string // cleared | failed | running
	Frames    int
	Seconds   float64
	Gems      int
	TotalGems int
	LivesLost int
}

// ReplayMaze проигрывает забег: ввод игрока по кадрам + сид. Паузы после поимки в симуляции
// не участвуют (клиент вызывает resume() сразу после "caught"), как и отсчёт.
func ReplayMaze(grid []string, seed int32, moves []MazeMove) (*MazeReplay, error) {
	return replayMaze(grid, seed, moves, nil)
}

// hook вызывается после каждого шага симуляции (нужен тестам для сверки траекторий с JS).
func replayMaze(grid []string, seed int32, moves []MazeMove, hook func(frame int, g *MazeGame)) (*MazeReplay, error) {
	g := NewMazeGame(grid, mulberry32(uint32(seed)))
	if !g.playable {
		return nil, fmt.Errorf("maze is not playable")
	}
	mi := 0
	frame := 0
	for ; frame < mazeMaxFrames; frame++ {
		for mi < len(moves) && moves[mi].F == frame {
			g.Turn(moves[mi].D)
			mi++
		}
		g.Update(mazeStep)
		if hook != nil {
			hook(frame, g)
		}
		if g.status == "caught" {
			g.resume()
			continue
		}
		if g.status == "cleared" || g.status == "failed" {
			frame++
			break
		}
	}
	res := "running"
	switch g.status {
	case "cleared":
		res = "cleared"
	case "failed":
		res = "failed"
	}
	return &MazeReplay{
		Result: res, Frames: frame, Seconds: jsRound(g.time*100) / 100,
		Gems: g.collected, TotalGems: g.totalGems, LivesLost: 3 - g.lives,
	}, nil
}

// MazeScore: 10 очков за гем + бонус за скорость (только за пройденный лабиринт).
func MazeScore(gems int, seconds float64, cleared bool) int {
	s := gems * 10
	if cleared {
		if b := 3000 - int(jsRound(seconds*10)); b > 0 {
			s += b
		}
	}
	return s
}
