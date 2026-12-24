package main

import (
	"encoding/json"
	"math"
	"os"
	"testing"
)

type mazeVector struct {
	Name  string     `json:"name"`
	Grid  []string   `json:"grid"`
	Seed  int32      `json:"seed"`
	Moves []MazeMove `json:"moves"`
	Trace []struct {
		F int          `json:"f"`
		P [][2]float64 `json:"p"`
	} `json:"trace"`
	Expect struct {
		Result    string  `json:"result"`
		Frames    int     `json:"frames"`
		Seconds   float64 `json:"seconds"`
		Gems      int     `json:"gems"`
		TotalGems int     `json:"totalGems"`
		LivesLost int     `json:"livesLost"`
	} `json:"expect"`
}

// Сверка Go-движка с JS побитово: те же ввод и сид должны давать те же траектории и тот же итог.
func TestMazeReplayMatchesJS(t *testing.T) {
	raw, err := os.ReadFile("testdata/maze_replay_vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var vs []mazeVector
	if err := json.Unmarshal(raw, &vs); err != nil {
		t.Fatal(err)
	}
	if len(vs) < 10 {
		t.Fatalf("too few vectors: %d", len(vs))
	}
	cleared, failed := 0, 0
	for _, v := range vs {
		t.Run(v.Name, func(t *testing.T) {
			trace := map[int][][2]float64{}
			for _, tr := range v.Trace {
				trace[tr.F] = tr.P
			}
			bad := 0
			res, err := replayMaze(v.Grid, v.Seed, v.Moves, func(frame int, g *MazeGame) {
				want, ok := trace[frame]
				if !ok || bad > 0 {
					return
				}
				all := append([]*mazeMover{g.runner}, g.chasers...)
				for i, m := range all {
					x, y := g.pos(m)
					if x != want[i][0] || y != want[i][1] {
						bad++
						t.Errorf("frame %d mover %d: got (%v,%v) want (%v,%v)", frame, i, x, y, want[i][0], want[i][1])
						return
					}
				}
			})
			if err != nil {
				t.Fatal(err)
			}
			e := v.Expect
			if res.Result != e.Result || res.Frames != e.Frames || res.Gems != e.Gems ||
				res.TotalGems != e.TotalGems || res.LivesLost != e.LivesLost || math.Abs(res.Seconds-e.Seconds) > 1e-9 {
				t.Fatalf("got %+v want %+v", *res, e)
			}
		})
		if v.Expect.Result == "cleared" {
			cleared++
		} else {
			failed++
		}
	}
	if cleared == 0 || failed == 0 {
		t.Fatalf("vectors must cover both outcomes (cleared=%d failed=%d)", cleared, failed)
	}
}

func TestMazeScore(t *testing.T) {
	if got := MazeScore(160, 185.0, true); got != 1600+1150 {
		t.Fatalf("score %d", got)
	}
	if got := MazeScore(10, 9999, true); got != 100 {
		t.Fatalf("bonus must floor at 0, got %d", got)
	}
	if got := MazeScore(50, 10, false); got != 500 {
		t.Fatalf("failed run gets no bonus, got %d", got)
	}
}
