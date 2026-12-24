import { MazeGame } from "./mazeEngine";

export const COLS = 15;
export const ROWS = 21;

// Структурная проверка рисунка (AI только транскрибирует, проверяет игра).
// grid: массив из 21 строки по 15 символов. Возвращает { ok, errors[], warnings[], marks[{c,r}] }.
export function validateGrid(grid, { unlocks = { boost: true, freeze: true } } = {}) {
    const errors = [];
    const warnings = [];
    const marks = [];
    if (!Array.isArray(grid) || grid.length !== ROWS || grid.some((r) => [...r].length !== COLS))
        return { ok: false, errors: ["The grid must be 15 × 21."], warnings, marks };
    const g = grid.map((r) => [...r]);
    const at = (c, r) => g[r]?.[c];

    g.forEach((row, r) => row.forEach((ch, c) => ch === "?" && marks.push({ c, r })));
    if (marks.length) errors.push(`${marks.length} unclear cell${marks.length > 1 ? "s" : ""}. Tap a cell to set it.`);

    let gaps = 0;
    for (let r = 0; r < ROWS; r++)
        for (let c = 0; c < COLS; c++)
            if ((r === 0 || c === 0 || r === ROWS - 1 || c === COLS - 1) && at(c, r) !== "W" && at(c, r) !== "?")
                gaps++, marks.push({ c, r });
    if (gaps) errors.push("The outer wall has gaps.");

    let blocks = 0;
    for (let r = 0; r < ROWS - 1; r++)
        for (let c = 0; c < COLS - 1; c++)
            if ([at(c, r), at(c + 1, r), at(c, r + 1), at(c + 1, r + 1)].every((x) => x === "W"))
                blocks++, marks.push({ c, r }, { c: c + 1, r }, { c, r: r + 1 }, { c: c + 1, r: r + 1 });
    if (blocks) errors.push("A 2 × 2 block is filled with walls.");

    const count = (s) => g.flat().filter((x) => x === s).length;
    const x = count("X");
    if (x !== 0 && x !== 2) errors.push(`Use zero or two wormholes (found ${x}).`);
    if (count("▢") && !unlocks.freeze) warnings.push("Square (freeze) is locked and will be ignored.");
    if (count("◯") && !unlocks.boost) warnings.push("Circle (double speed) is locked and will be ignored.");

    if (!errors.length) {
        const game = new MazeGame(grid, {}, { unlocks });
        if (!game.playable) errors.push("There is no floor to run on.");
        else {
            const floors = game.cells.flat().filter((c) => c !== "W").length;
            const lost = floors - game.reachCount;
            if (lost > 0) warnings.push(`${lost} floor cell${lost > 1 ? "s are" : " is"} unreachable. No gems there.`);
            if (game.totalGems < 10) errors.push("The maze needs more open floor.");
        }
    }
    return { ok: !errors.length, errors, warnings, marks };
}
