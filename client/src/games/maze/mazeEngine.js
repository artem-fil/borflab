// Чистая логика игры, без DOM и React. Координаты в клетках.
// Направления: 0=вверх, 1=вправо, 2=вниз, 3=влево.
// Симуляция детерминирована: фиксированный шаг STEP + сид от сервера (для проверки забега на бэке).
export const DX = [0, 1, 0, -1];
export const DY = [-1, 0, 1, 0];
export const STEP = 1 / 60;
const opp = (d) => (d + 2) & 3;

export function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// Коды клеток от AI: W стена, . пол, X червоточина, ▢ заморозка, ◯ двойная скорость, ? неясно
export class MazeGame {
    constructor(rows, cb = {}, { speed = 5.2, rng = Math.random, unlocks = { boost: true, freeze: true } } = {}) {
        this.cb = cb;
        this.rng = rng;
        this.speed = speed;
        this.rows = rows.length;
        this.cols = [...rows[0]].length;
        this.worms = [];
        this.pickupInit = new Map();
        this.cells = rows.map((row, r) =>
            [...row].map((ch, c) => {
                if (ch === "W") return "W";
                if (ch === "X") this.worms.push({ c, r });
                if (ch === "▢" && unlocks.freeze) this.pickupInit.set(r * this.cols + c, "freeze");
                if (ch === "◯" && unlocks.boost) this.pickupInit.set(r * this.cols + c, "boost");
                return ".";
            })
        );
        if (this.worms.length !== 2) this.worms = []; // спека: ноль или две

        const near = (tx, ty) => {
            let best = null;
            let bd = 1e9;
            for (let r = 0; r < this.rows; r++)
                for (let c = 0; c < this.cols; c++) {
                    if (!this.isOpen(c, r) || this.wormAt(c, r) >= 0) continue;
                    const d = (c - tx) ** 2 + (r - ty) ** 2;
                    if (d < bd) ((bd = d), (best = { c, r }));
                }
            return best;
        };
        const W = this.cols - 1;
        const H = this.rows - 1;
        const runner = near(0, 0);
        this.playable = !!runner;
        this.gems = new Set();
        this.chasers = [];
        this.runner = null;
        this.totalGems = 0;
        this.reachCount = 0;
        this.freezeT = 0;
        this.boostT = 0;
        if (!runner) return;
        this.starts = { runner, chasers: [near(W, 0), near(0, H), near(W, H)] };

        // гемы только на достижимых клетках; недостижимые просто остаются без гемов
        const seen = new Set([runner.r * this.cols + runner.c]);
        const q = [runner];
        while (q.length) {
            const { c, r } = q.shift();
            const nb = [0, 1, 2, 3].filter((d) => this.canGo(c, r, d)).map((d) => ({ c: c + DX[d], r: r + DY[d] }));
            const w = this.wormAt(c, r);
            if (w >= 0) nb.push(this.worms[1 - w]);
            for (const n of nb) {
                const k = n.r * this.cols + n.c;
                if (!seen.has(k)) (seen.add(k), q.push(n));
            }
        }
        this.reachCount = seen.size;
        this.gemList = [...seen].filter((k) => {
            const c = k % this.cols;
            const r = (k / this.cols) | 0;
            return this.wormAt(c, r) < 0 && !(c === runner.c && r === runner.r);
        });
        this.totalGems = this.gemList.length;
        this.reset();
    }

    reset() {
        this.lives = 3;
        this.collected = 0;
        this.time = 0;
        this.status = "playing"; // playing | caught | failed | cleared
        this.gems = new Set(this.gemList);
        this.pickups = new Map(this.pickupInit);
        this.placeAll();
    }

    // после поимки: все на старт; гемы и использованные функции остаются, эффекты заканчиваются
    resume() {
        this.status = "playing";
        this.freezeT = this.boostT = 0;
        this.placeAll();
    }

    mk(s) {
        return { c: s.c, r: s.r, d: -1, t: 0, want: -1, face: 0, lock: -1 };
    }
    placeAll() {
        this.runner = this.mk(this.starts.runner);
        this.chasers = this.starts.chasers.map((s) => ({ ...this.mk(s), mode: "search", last: null, lostT: 0 }));
    }

    isOpen(c, r) {
        return c >= 0 && r >= 0 && c < this.cols && r < this.rows && this.cells[r][c] !== "W";
    }
    canGo(c, r, d) {
        return this.isOpen(c + DX[d], r + DY[d]);
    }
    wormAt(c, r) {
        return this.worms.findIndex((w) => w.c === c && w.r === r);
    }
    pos(m) {
        const k = m.d >= 0 ? m.t : 0;
        return { x: m.c + 0.5 + (m.d >= 0 ? DX[m.d] * k : 0), y: m.r + 0.5 + (m.d >= 0 ? DY[m.d] * k : 0) };
    }

    turn(d) {
        if (this.status === "playing") this.runner.want = d;
    }

    step(m, dist, onArrive) {
        let guard = 0;
        while (dist > 1e-6 && guard++ < 12) {
            if (m.d < 0) {
                if (m.want >= 0 && this.canGo(m.c, m.r, m.want))
                    ((m.d = m.want), (m.face = m.d), (m.t = 0), (m.want = -1));
                else break;
            }
            if (m.want >= 0 && m.want === opp(m.d) && (m.t > 0 || this.canGo(m.c, m.r, m.want))) {
                if (m.t > 0) ((m.c += DX[m.d]), (m.r += DY[m.d]), (m.t = 1 - m.t));
                m.d = m.want;
                m.face = m.d;
                m.want = -1;
            }
            // запоздалый поворот: только что проехали перекрёсток
            if (
                m === this.runner &&
                m.d >= 0 &&
                m.t <= 0.4 &&
                m.want >= 0 &&
                m.want !== m.d &&
                this.canGo(m.c, m.r, m.want)
            ) {
                const a = this.pos(m);
                m.d = m.face = m.want;
                m.want = -1;
                const b = this.pos(m);
                m.sx = a.x - b.x; // только для плавной отрисовки
                m.sy = a.y - b.y;
            }
            const need = 1 - m.t;
            if (dist < need) {
                m.t += dist;
                dist = 0;
            } else {
                dist -= need;
                m.c += DX[m.d];
                m.r += DY[m.d];
                m.t = 0;
                onArrive(m);
                if (m.want >= 0 && this.canGo(m.c, m.r, m.want)) ((m.d = m.want), (m.face = m.d), (m.want = -1));
                else if (!this.canGo(m.c, m.r, m.d)) m.d = -1;
            }
        }
    }

    runnerArrive(m) {
        const k = m.r * this.cols + m.c;
        if (this.gems.delete(k)) {
            this.collected++;
            this.cb.onGem?.(this.collected);
        }
        const p = this.pickups.get(k);
        if (p) {
            this.pickups.delete(k); // раз за игру
            if (p === "freeze") this.freezeT = 5;
            else this.boostT = 5;
            this.cb.onPickup?.(p);
        }
        if (this.worms.length) {
            const w = this.wormAt(m.c, m.r);
            if (w < 0) m.lock = -1;
            else if (m.lock !== w) {
                const o = this.worms[1 - w];
                m.c = o.c;
                m.r = o.r;
                m.lock = 1 - w; // без мгновенного возврата
                this.cb.onWorm?.();
            }
        }
    }

    firstStep(c, r, tc, tr) {
        const prev = new Set([r * this.cols + c]);
        const q = [{ c, r, first: -1 }];
        while (q.length) {
            const n = q.shift();
            if (n.c === tc && n.r === tr) return n.first;
            for (let d = 0; d < 4; d++) {
                if (!this.canGo(n.c, n.r, d)) continue;
                const nc = n.c + DX[d];
                const nr = n.r + DY[d];
                const k = nr * this.cols + nc;
                if (prev.has(k)) continue;
                prev.add(k);
                q.push({ c: nc, r: nr, first: n.first < 0 ? d : n.first });
            }
        }
        return -1;
    }

    think(m) {
        if (m.mode === "pursue") return; // want выставляет sight()
        const opts = [0, 1, 2, 3].filter((d) => this.canGo(m.c, m.r, d));
        if (!opts.length) return void (m.want = -1);
        if (m.mode === "lost" && m.last) {
            if (m.c === m.last.c && m.r === m.last.r) m.mode = "search";
            else {
                const d = this.firstStep(m.c, m.r, m.last.c, m.last.r);
                if (d >= 0) return void (m.want = d);
                m.mode = "search";
            }
        }
        const fwd = m.d >= 0 ? opts.filter((d) => d !== opp(m.d)) : opts;
        const pool = fwd.length ? fwd : opts;
        m.want = m.d >= 0 && pool.includes(m.d) && this.rng() < 0.5 ? m.d : pool[Math.floor(this.rng() * pool.length)];
    }

    // видит бегуна по прямому коридору до 6 клеток
    sight(m) {
        const cell = (p) => ({ c: Math.round(p.x - 0.5), r: Math.round(p.y - 0.5) });
        const a = cell(this.pos(m));
        const b = cell(this.pos(this.runner));
        let d;
        let n;
        if (a.c === b.c && a.r !== b.r) ((d = b.r < a.r ? 0 : 2), (n = Math.abs(b.r - a.r)));
        else if (a.r === b.r && a.c !== b.c) ((d = b.c > a.c ? 1 : 3), (n = Math.abs(b.c - a.c)));
        else return null;
        if (n > 6) return null;
        for (let i = 1; i <= n; i++) if (!this.isOpen(a.c + DX[d] * i, a.r + DY[d] * i)) return null;
        return { d, cell: b };
    }

    update(dt) {
        if (this.status !== "playing" || !this.runner) return;
        this.time += dt;
        this.freezeT = Math.max(0, this.freezeT - dt);
        this.boostT = Math.max(0, this.boostT - dt);
        const k = Math.exp(-25 * dt);
        this.runner.sx = (this.runner.sx || 0) * k;
        this.runner.sy = (this.runner.sy || 0) * k;
        this.step(this.runner, this.speed * (this.boostT > 0 ? 2 : 1) * dt, (m) => this.runnerArrive(m));

        const cs = this.speed * (this.freezeT > 0 ? 0.5 : 1) * dt;
        for (const ch of this.chasers) {
            const s = this.sight(ch);
            if (s) ((ch.mode = "pursue"), (ch.last = s.cell), (ch.lostT = 0), (ch.want = s.d));
            else if (ch.mode === "pursue") ((ch.mode = "lost"), (ch.lostT = 0));
            else if (ch.mode === "lost" && (ch.lostT += dt) > 4) ch.mode = "search";
            if (ch.d < 0) this.think(ch);
            this.step(ch, cs, (m) => this.think(m));
        }

        const rp = this.pos(this.runner);
        for (let i = 0; i < this.chasers.length; i++) {
            const cp = this.pos(this.chasers[i]);
            const ddx = rp.x - cp.x;
            const ddy = rp.y - cp.y;
            if (ddx * ddx + ddy * ddy < 0.36) {
                this.lives--;
                this.status = this.lives > 0 ? "caught" : "failed";
                this.cb.onCaught?.(i, this.status);
                return;
            }
        }
        if (this.gems.size === 0) {
            this.status = "cleared";
            this.cb.onClear?.();
        }
    }
}
