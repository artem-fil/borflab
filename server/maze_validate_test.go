package main

import (
	"strings"
	"testing"
)

func TestValidateMazeGrid(t *testing.T) {
	if err := ValidateMazeGrid(MazeDemoGrid); err != nil {
		t.Fatalf("demo must be valid: %v", err)
	}
	if err := ValidateMazeGrid(sealedGrid()); err != nil {
		t.Fatalf("sealed must be valid: %v", err)
	}
	mut := func(f func(g []string)) []string { g := append([]string{}, MazeDemoGrid...); f(g); return g }
	cases := map[string][]string{
		"gap in outer wall": mut(func(g []string) { g[0] = "WWWW.WWWWWWWWWW" }),
		"2x2 block":         mut(func(g []string) { g[5], g[6] = "W.WWWWWWWWWWW.W", "W.WWWWWWWWWWW.W" }),
		"one wormhole":      mut(func(g []string) { g[1] = strings.Replace(g[1], "X", ".", 1) }),
		"three wormholes":   mut(func(g []string) { g[3] = "W.W..XW.W...W.W" }),
		"unclear cell":      mut(func(g []string) { g[3] = "W.W..?W.W...W.W" }),
		"too few rows":      MazeDemoGrid[:20],
		"all walls": mut(func(g []string) {
			for i := range g {
				g[i] = strings.Repeat("W", 15)
			}
		}),
	}
	for name, g := range cases {
		if ValidateMazeGrid(g) == nil {
			t.Errorf("%s: expected an error", name)
		}
	}
}

func TestNormalizeMazeGrid(t *testing.T) {
	g := append([]string{}, MazeDemoGrid...)
	g[6] = "W..▢...◯......W"
	out, err := NormalizeMazeGrid(g, MazeUnlocks{})
	if err != nil || out[6] != "W.............W" {
		t.Fatalf("locked functions become floor: %q %v", out[6], err)
	}
	out, _ = NormalizeMazeGrid(g, MazeUnlocks{Boost: true})
	if out[6] != "W.......◯......W"[:3]+"."+"W.......◯......W"[4:] && !strings.Contains(out[6], "◯") || strings.Contains(out[6], "▢") {
		t.Fatalf("boost only: %q", out[6])
	}
	if _, err := NormalizeMazeGrid(append(g[:20], "WWWWWWWWWWWWWWW?"), MazeUnlocks{}); err == nil {
		t.Fatal("wrong width must fail")
	}
	if u := MazeUnlocksFor(2); u.Boost || u.Freeze {
		t.Fatal("2 mazes unlock nothing")
	}
	if u := MazeUnlocksFor(3); !u.Boost || u.Freeze {
		t.Fatal("3 unlock boost")
	}
	if u := MazeUnlocksFor(6); !u.Boost || !u.Freeze {
		t.Fatal("6 unlock both")
	}
}

func TestNormalizeMazeScan(t *testing.T) {
	rows := append([]string{}, MazeDemoGrid...)
	if s := normalizeMazeScan(aiScanRaw{Status: "ok", Grid: rows}); s.Status != "ok" || len(s.Grid) != 21 || len(s.Issues) != 0 {
		t.Fatalf("clean: %+v", s)
	}
	rows[4] = "W...?.....Z...W" // неизвестный символ Z тоже считается неясной клеткой
	s := normalizeMazeScan(aiScanRaw{Status: "ok", Grid: rows})
	if s.Status != "needs_review" || len(s.Issues) != 2 {
		t.Fatalf("unclear: %+v", s)
	}
	if s := normalizeMazeScan(aiScanRaw{Status: "unreadable"}); s.Status != "unreadable" || len(s.Grid) != 0 || len(s.Issues) != 1 {
		t.Fatalf("unreadable: %+v", s)
	}
	if s := normalizeMazeScan(aiScanRaw{Status: "ok", Grid: rows[:5]}); s.Status != "unreadable" {
		t.Fatalf("short grid: %+v", s)
	}
}

func TestCleanMazeTitle(t *testing.T) {
	if got := CleanMazeTitle("  a\x00b\n  "); got != "ab" {
		t.Fatalf("%q", got)
	}
	if got := CleanMazeTitle(strings.Repeat("я", 40)); len([]rune(got)) != 24 {
		t.Fatalf("title must be cut to 24 runes: %d", len([]rune(got)))
	}
}
