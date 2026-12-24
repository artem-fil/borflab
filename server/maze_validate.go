package main

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strings"
)

// Структурная проверка нарисованного лабиринта. Та же логика, что в клиенте (mazeValidate.js).
// AI только транскрибирует рисунок, проверяет игра, а теперь и сервер.

const mazeMinGems = 10

// Допустимые коды клетки в сохранённом лабиринте (знак вопроса бывает только в ответе скана).
func mazeCellRune(r rune, allowUnclear bool) bool {
	switch r {
	case 'W', '.', 'X', '▢', '◯':
		return true
	case '?':
		return allowUnclear
	}
	return false
}

type MazeUnlocks struct {
	Boost  bool // ◯ двойная скорость, после 3 созданных
	Freeze bool // ▢ заморозка, после 6 созданных
}

func MazeUnlocksFor(created int) MazeUnlocks {
	return MazeUnlocks{Boost: created >= 3, Freeze: created >= 6}
}

// NormalizeMazeGrid проверяет форму и коды и возвращает сетку, в которой закрытые функции
// заменены на пол (как и обещает превью: «locked and will be ignored»).
func NormalizeMazeGrid(grid []string, un MazeUnlocks) ([]string, error) {
	if len(grid) != mazeRows {
		return nil, fmt.Errorf("the grid must have %d rows", mazeRows)
	}
	out := make([]string, mazeRows)
	for r, row := range grid {
		rs := []rune(row)
		if len(rs) != mazeCols {
			return nil, fmt.Errorf("row %d must have %d cells", r+1, mazeCols)
		}
		for c, ch := range rs {
			if !mazeCellRune(ch, false) {
				return nil, fmt.Errorf("unsupported cell at row %d, column %d", r+1, c+1)
			}
			if (ch == '◯' && !un.Boost) || (ch == '▢' && !un.Freeze) {
				rs[c] = '.'
			}
		}
		out[r] = string(rs)
	}
	return out, nil
}

// ValidateMazeGrid возвращает первую найденную проблему (nil, если лабиринт годится для игры).
func ValidateMazeGrid(grid []string) error {
	if len(grid) != mazeRows {
		return fmt.Errorf("the grid must have %d rows", mazeRows)
	}
	cells := make([][]rune, mazeRows)
	for r, row := range grid {
		cells[r] = []rune(row)
		if len(cells[r]) != mazeCols {
			return fmt.Errorf("row %d must have %d cells", r+1, mazeCols)
		}
	}
	at := func(c, r int) rune { return cells[r][c] }

	worms := 0
	for r := 0; r < mazeRows; r++ {
		for c := 0; c < mazeCols; c++ {
			if !mazeCellRune(at(c, r), false) {
				return fmt.Errorf("unsupported cell at row %d, column %d", r+1, c+1)
			}
			if at(c, r) == 'X' {
				worms++
			}
			edge := r == 0 || c == 0 || r == mazeRows-1 || c == mazeCols-1
			if edge && at(c, r) != 'W' {
				return fmt.Errorf("the outer wall has a gap at row %d, column %d", r+1, c+1)
			}
		}
	}
	for r := 0; r < mazeRows-1; r++ {
		for c := 0; c < mazeCols-1; c++ {
			if at(c, r) == 'W' && at(c+1, r) == 'W' && at(c, r+1) == 'W' && at(c+1, r+1) == 'W' {
				return fmt.Errorf("a 2x2 block of walls at row %d, column %d", r+1, c+1)
			}
		}
	}
	if worms != 0 && worms != 2 {
		return fmt.Errorf("use zero or two wormholes (found %d)", worms)
	}
	g := NewMazeGame(grid, func() float64 { return 0.5 })
	if !g.playable {
		return fmt.Errorf("there is no floor to run on")
	}
	if g.totalGems < mazeMinGems {
		return fmt.Errorf("the maze needs more open floor")
	}
	return nil
}

// MazeLayoutHash: ключ раскладки (одинаковые раскладки разных авторов можно сравнивать).
func MazeLayoutHash(grid []string) string {
	sum := sha256.Sum256([]byte(strings.Join(grid, "|")))
	return hex.EncodeToString(sum[:])
}

// чистим название: без управляющих символов, не длиннее 24 рун
func CleanMazeTitle(s string) string {
	var b strings.Builder
	n := 0
	for _, r := range strings.TrimSpace(s) {
		if r < 32 || r == 127 {
			continue
		}
		if n >= 24 {
			break
		}
		b.WriteRune(r)
		n++
	}
	return strings.TrimSpace(b.String())
}
