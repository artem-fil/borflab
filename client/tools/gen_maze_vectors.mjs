// Генерирует server/testdata/maze_replay_vectors.json из настоящего JS-движка (для сверки с Go).
// Запускать после ЛЮБОЙ правки mazeEngine.js:
//   npx esbuild client/tools/gen_maze_vectors.mjs --bundle --platform=node --format=esm --outfile=/tmp/gen.mjs && node /tmp/gen.mjs
// (пути относительные от client/tools; поправить, если структура другая)
import { MazeGame, STEP, mulberry32 } from "../src/games/maze/mazeEngine.js";
import { MAZE } from "../src/games/maze/mazeData.js";
import fs from "fs";

const ALL = { boost: true, freeze: true };
const demo = MAZE.grid;
const fn = [...demo]; fn[6] = "W.▢.........◯.W"; fn[14] = "W.▢.........◯.W"; // с функциями
const noworm = demo.map((r) => r.replace("X", "."));
// охотники заперты в своих углах: бегун может пройти лабиринт целиком (вектор "cleared")
const sealed = Array.from({ length: 21 }, (_, r) => Array.from({ length: 15 }, (_, c) => (r === 0 || r === 20 || c === 0 || c === 14 || c === 7 || r === 10 ? "W" : ".")).join(""));
const put = (r, c, ch) => { sealed[r] = sealed[r].slice(0, c) + ch + sealed[r].slice(c + 1); };
put(3, 3, "X"); put(8, 5, "X"); put(2, 5, "▢"); put(6, 2, "◯"); put(4, 4, "W"); put(4, 5, "W"); put(7, 3, "W"); put(6, 5, "W");
const grids = { demo, fn, noworm };

function run(name, grid, seed, driver, maxFrames = 60 * 60 * 6) {
    const g = new MazeGame(grid, {}, { rng: mulberry32(seed), unlocks: ALL });
    const moves = [];
    const trace = [];
    let frame = 0;
    const turn = (d) => { moves.push({ f: frame, d }); g.turn(d); };
    while (frame < maxFrames) {
        driver(g, frame, turn);
        g.update(STEP);
        if (frame % 25 === 0) trace.push({ f: frame, p: [g.runner, ...g.chasers].map((m) => { const q = g.pos(m); return [q.x, q.y]; }) });
        frame++;
        if (g.status === "caught") { g.resume(); continue; }
        if (g.status === "cleared" || g.status === "failed") break;
    }
    const res = g.status === "cleared" ? "cleared" : g.status === "failed" ? "failed" : "running";
    return { name, grid, seed, moves, trace, expect: { result: res, frames: frame, seconds: Math.round(g.time * 100) / 100, gems: g.collected, totalGems: g.totalGems, livesLost: 3 - g.lives } };
}

// случайный ввод, детерминированный свой RNG
const randomDriver = (seed, every) => { const r = mulberry32(seed ^ 0x9e3779b9); return (g, f, turn) => { if (f % every === 0) turn(Math.floor(r() * 4)); }; };

// бот: идёт к ближайшему гему (червоточины обходит, кроме первого захода), команда только в целых клетках
const mkBot = (visitWorm) => {
    let visited = !visitWorm;
    const DXs = [0, 1, 0, -1], DYs = [-1, 0, 1, 0];
    const bfs = (g, from, goal, avoidWorms) => {
        const seen = new Set([from.r * g.cols + from.c]); const q = [{ ...from, first: -1 }];
        while (q.length) {
            const n = q.shift();
            if (goal(n.c, n.r)) return n.first;
            for (let d = 0; d < 4; d++) {
                if (!g.canGo(n.c, n.r, d)) continue;
                const c = n.c + DXs[d], r = n.r + DYs[d], k = r * g.cols + c;
                if (seen.has(k) || (avoidWorms && g.wormAt(c, r) >= 0 && !(c === goalWorm?.c && r === goalWorm?.r))) continue;
                seen.add(k); q.push({ c, r, first: n.first < 0 ? d : n.first });
            }
        }
        return -1;
    };
    let goalWorm = null;
    return (g, f, turn) => {
        const m = g.runner;
        if (g.status !== "playing") return;
        if (!visited && g.worms.length) {
            if (m.lock >= 0) visited = true; // уже телепортировались
            goalWorm = g.worms[0];
        } else goalWorm = null;
        const from = m.d >= 0 ? { c: m.c + DXs[m.d], r: m.r + DYs[m.d] } : { c: m.c, r: m.r };
        const gset = g.gems;
        const target = !visited && goalWorm ? (c, r) => c === goalWorm.c && r === goalWorm.r : (c, r) => gset.has(r * g.cols + c);
        const d = bfs(g, from, target, true);
        if (d >= 0 && d !== m.want && (m.d < 0 || d !== m.d)) turn(d);
    };
};
const botDriver = mkBot(false);

const out = [];
for (const [gn, grid] of Object.entries(grids)) {
    for (const seed of [1, 7, 12345, 987654321]) {
        out.push(run(`${gn}-random-${seed}`, grid, seed, randomDriver(seed, 11), 60 * 60 * 2));
        out.push(run(`${gn}-bot-${seed}`, grid, seed, mkBot(false)));
    }
}
for (const seed of [3, 99, 424242]) out.push(run(`sealed-bot-${seed}`, sealed, seed, mkBot(false)), run(`sealed-worm-${seed}`, sealed, seed, mkBot(true)));
const summary = out.map((v) => `${v.name}: ${v.expect.result} f=${v.expect.frames} gems=${v.expect.gems}/${v.expect.totalGems} lost=${v.expect.livesLost}`);
console.log(summary.join("\n"));
fs.writeFileSync("../../server/testdata/maze_replay_vectors.json", JSON.stringify(out));
console.log("bytes", fs.statSync("../../server/testdata/maze_replay_vectors.json").size);
