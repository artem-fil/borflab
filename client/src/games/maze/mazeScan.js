// Сканер нарисованного лабиринта на обычном компьютерном зрении (без AI).
// Вход: { data: RGBA, width, height } (фото листа). Выход: { status, grid[21], issues[], debug }.
//
// Идея: обязательная сплошная рамка лабиринта это самый крупный связный кусок «чернил».
// По нему находим четыре угла сетки, выпрямляем (гомография), для каждой из 15x21 клеток
// измеряем долю закрашенного: много = стена, немного = значок (X, квадрат, круг), ноль = пол.
// Ориентацию листа определяем по подписям: буквы A-O сверху и номера строк 01-21 слева.

export const COLS = 15;
export const ROWS = 21;

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ───────────── маска «чернил» ─────────────
function prepare(img) {
    const { data, width: W, height: H } = img;
    const N = W * H;
    const lum = new Uint8Array(N);
    const chr = new Uint8Array(N);
    const hist = new Uint32Array(256);
    for (let i = 0, p = 0; i < N; i++, p += 4) {
        const r = data[p];
        const g = data[p + 1];
        const b = data[p + 2];
        const l = (77 * r + 150 * g + 29 * b) >> 8;
        lum[i] = l;
        chr[i] = Math.max(r, g, b) - Math.min(r, g, b);
        hist[l]++;
    }
    const pct = (q) => {
        let acc = 0;
        const target = N * q;
        for (let v = 0; v < 256; v++) {
            acc += hist[v];
            if (acc >= target) return v;
        }
        return 255;
    };
    const P90 = pct(0.9);

    // лист = яркая область; всё, что связано с краем кадра через тёмное, считается «вне листа» (стол и т.п.)
    const paperCut = 0.6 * P90;
    const outside = new Uint8Array(N);
    const stack = new Int32Array(N);
    let sp = 0;
    const push = (i) => {
        if (!outside[i] && lum[i] < paperCut) {
            outside[i] = 1;
            stack[sp++] = i;
        }
    };
    for (let x = 0; x < W; x++) (push(x), push((H - 1) * W + x));
    for (let y = 0; y < H; y++) (push(y * W), push(y * W + W - 1));
    while (sp) {
        const i = stack[--sp];
        const x = i % W;
        if (x > 0) push(i - 1);
        if (x < W - 1) push(i + 1);
        if (i >= W) push(i - W);
        if (i < N - W) push(i + W);
    }

    // чернила: тёмное или насыщенное, и не вне листа
    const lumCut = clamp(0.42 * P90, 38, 110);
    const colorLumCut = 0.8 * P90;
    const ink = new Uint8Array(N);
    for (let i = 0; i < N; i++) if (!outside[i] && (lum[i] < lumCut || (chr[i] > 55 && lum[i] < colorLumCut))) ink[i] = 1;
    // подписи и сетка: просто «темнее бумаги»
    const textCut = 0.66 * P90;
    return { W, H, N, lum, chr, ink, outside, textCut, P90 };
}

// чувствительная маска для тонких значков: темнее локального среднего (окно ~ 2 клетки) или заметно цветная
function softInk(lum, chr, outside, W, H) {
    const win = Math.max(9, Math.round(0.02 * Math.max(W, H))) | 1;
    const half = win >> 1;
    const I = new Float64Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) {
        let row = 0;
        for (let x = 0; x < W; x++) {
            row += lum[y * W + x];
            I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + row;
        }
    }
    const out = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
        const y0 = Math.max(0, y - half);
        const y1 = Math.min(H, y + half + 1);
        for (let x = 0; x < W; x++) {
            const i = y * W + x;
            if (outside[i]) continue;
            const x0 = Math.max(0, x - half);
            const x1 = Math.min(W, x + half + 1);
            const sum = I[y1 * (W + 1) + x1] - I[y0 * (W + 1) + x1] - I[y1 * (W + 1) + x0] + I[y0 * (W + 1) + x0];
            const mean = sum / ((x1 - x0) * (y1 - y0));
            const l = lum[i];
            out[i] = l < 0.8 * mean || (chr[i] > 45 && l < 0.92 * mean) ? 1 : 0;
        }
    }
    return out;
}

// ───────────── расстояние до фона (хамфер 3-4) ─────────────
function distanceTransform(mask, W, H) {
    const INF = 60000;
    const d = new Uint16Array(W * H);
    for (let i = 0; i < d.length; i++) d[i] = mask[i] ? INF : 0;
    for (let y = 0; y < H; y++)
        for (let x = 0; x < W; x++) {
            const i = y * W + x;
            if (!d[i]) continue;
            let v = d[i];
            if (x > 0) v = Math.min(v, d[i - 1] + 3);
            if (y > 0) {
                v = Math.min(v, d[i - W] + 3);
                if (x > 0) v = Math.min(v, d[i - W - 1] + 4);
                if (x < W - 1) v = Math.min(v, d[i - W + 1] + 4);
            }
            d[i] = v;
        }
    for (let y = H - 1; y >= 0; y--)
        for (let x = W - 1; x >= 0; x--) {
            const i = y * W + x;
            if (!d[i]) continue;
            let v = d[i];
            if (x < W - 1) v = Math.min(v, d[i + 1] + 3);
            if (y < H - 1) {
                v = Math.min(v, d[i + W] + 3);
                if (x < W - 1) v = Math.min(v, d[i + W + 1] + 4);
                if (x > 0) v = Math.min(v, d[i + W - 1] + 4);
            }
            d[i] = v;
        }
    return d;
}

// самый большой связный кусок маски; возвращает { xs, ys } его пикселей
function largestComponent(core, W, H) {
    const N = W * H;
    const label = new Int32Array(N);
    const stack = new Int32Array(N);
    let best = 0;
    let bestSize = 0;
    let next = 0;
    for (let s = 0; s < N; s++) {
        if (!core[s] || label[s]) continue;
        next++;
        let size = 0;
        let sp = 0;
        let border = false;
        stack[sp++] = s;
        label[s] = next;
        while (sp) {
            const i = stack[--sp];
            size++;
            const x = i % W;
            if (x < 2 || x >= W - 2 || i < 2 * W || i >= N - 2 * W) border = true;
            if (x > 0 && core[i - 1] && !label[i - 1]) ((label[i - 1] = next), (stack[sp++] = i - 1));
            if (x < W - 1 && core[i + 1] && !label[i + 1]) ((label[i + 1] = next), (stack[sp++] = i + 1));
            if (i >= W && core[i - W] && !label[i - W]) ((label[i - W] = next), (stack[sp++] = i - W));
            if (i < N - W && core[i + W] && !label[i + W]) ((label[i + W] = next), (stack[sp++] = i + W));
        }
        if (!border && size > bestSize) ((bestSize = size), (best = next));
    }
    if (!best) return null;
    const xs = new Int32Array(bestSize);
    const ys = new Int32Array(bestSize);
    let k = 0;
    for (let i = 0; i < N; i++)
        if (label[i] === best) {
            xs[k] = i % W;
            ys[k] = (i / W) | 0;
            k++;
        }
    return { xs, ys };
}

// ───────────── геометрия ─────────────
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const len = (a) => Math.hypot(a[0], a[1]);

function intersect(p, d, q, e) {
    const den = d[0] * e[1] - d[1] * e[0];
    if (Math.abs(den) < 1e-9) return null;
    const t = ((q[0] - p[0]) * e[1] - (q[1] - p[1]) * e[0]) / den;
    return [p[0] + d[0] * t, p[1] + d[1] * t];
}

// прямая по внешнему краю куска между углами P0 -> P1 (по часовой стрелке в координатах экрана)
function fitOuterLine(comp, P0, P1) {
    const L = len(sub(P1, P0));
    const u = [(P1[0] - P0[0]) / L, (P1[1] - P0[1]) / L];
    const n = [u[1], -u[0]]; // наружу
    const B = 48;
    const best = new Float32Array(B).fill(-1e9);
    const { xs, ys } = comp;
    for (let k = 0; k < xs.length; k++) {
        const dx = xs[k] - P0[0];
        const dy = ys[k] - P0[1];
        const s = (dx * u[0] + dy * u[1]) / L;
        if (s < 0.1 || s > 0.9) continue;
        const o = dx * n[0] + dy * n[1];
        const b = Math.min(B - 1, Math.floor(((s - 0.1) / 0.8) * B));
        if (o > best[b]) best[b] = o;
    }
    let pts = [];
    for (let b = 0; b < B; b++) if (best[b] > -1e8) pts.push([0.1 + ((b + 0.5) / B) * 0.8, best[b]]);
    if (pts.length < 8) return null;
    let a = 0;
    let c = 0;
    for (let iter = 0; iter < 3; iter++) {
        const m = pts.length;
        let sx = 0;
        let sy = 0;
        let sxx = 0;
        let sxy = 0;
        for (const [x, y] of pts) ((sx += x), (sy += y), (sxx += x * x), (sxy += x * y));
        const den = m * sxx - sx * sx;
        c = den ? (m * sxy - sx * sy) / den : 0;
        a = (sy - c * sx) / m;
        const res = pts.map(([x, y]) => y - (a + c * x));
        const sd = Math.max(1, Math.sqrt(res.reduce((t, r) => t + r * r, 0) / m));
        pts = pts.filter((_, i) => Math.abs(res[i]) <= 2.2 * sd);
        if (pts.length < 6) break;
    }
    return { P0, u, n, L, a, c };
}

const linePoint = (ln, s, shift) => [ln.P0[0] + s * ln.L * ln.u[0] + (ln.a + ln.c * s + shift) * ln.n[0], ln.P0[1] + s * ln.L * ln.u[1] + (ln.a + ln.c * s + shift) * ln.n[1]];

function quadFromLines(lines, shifts) {
    const segs = lines.map((ln, i) => {
        const p = linePoint(ln, 0, shifts[i]);
        const q = linePoint(ln, 1, shifts[i]);
        return [p, sub(q, p)];
    });
    const out = [];
    for (let i = 0; i < 4; i++) {
        const a = segs[(i + 3) % 4];
        const b = segs[i];
        const pt = intersect(a[0], a[1], b[0], b[1]);
        if (!pt) return null;
        out.push(pt);
    }
    return out; // TL, TR, BR, BL (в порядке, заданном линиями)
}

// квадрат [0,1]^2 -> четырёхугольник (Хекберт)
function homography(q) {
    const [p0, p1, p2, p3] = q;
    const dx1 = p1[0] - p2[0];
    const dx2 = p3[0] - p2[0];
    const dx3 = p0[0] - p1[0] + p2[0] - p3[0];
    const dy1 = p1[1] - p2[1];
    const dy2 = p3[1] - p2[1];
    const dy3 = p0[1] - p1[1] + p2[1] - p3[1];
    let g = 0;
    let h = 0;
    if (Math.abs(dx3) > 1e-9 || Math.abs(dy3) > 1e-9) {
        const den = dx1 * dy2 - dy1 * dx2;
        g = (dx3 * dy2 - dy3 * dx2) / den;
        h = (dx1 * dy3 - dy1 * dx3) / den;
    }
    const a = p1[0] - p0[0] + g * p1[0];
    const b = p3[0] - p0[0] + h * p3[0];
    const d = p1[1] - p0[1] + g * p1[1];
    const e = p3[1] - p0[1] + h * p3[1];
    return (u, v) => {
        const w = g * u + h * v + 1;
        return [(a * u + b * v + p0[0]) / w, (d * u + e * v + p0[1]) / w];
    };
}

// ───────────── подписи вокруг сетки: ориентация ─────────────
// сколько «штрихов» (букв/цифр) видно вдоль полосы снаружи стороны P0->P1
function labelRuns(P, outward, cell, side, isText) {
    const [P0, P1] = side;
    const L = len(sub(P1, P0));
    const u = [(P1[0] - P0[0]) / L, (P1[1] - P0[1]) / L];
    const step = 1.5;
    const bins = Math.floor(L / step);
    const occ = new Uint8Array(bins);
    for (let k = 0; k < bins; k++) {
        const t = k * step;
        for (let o = 0.15 * cell; o < 1.15 * cell; o += step) {
            const x = Math.round(P0[0] + u[0] * t + outward[0] * o);
            const y = Math.round(P0[1] + u[1] * t + outward[1] * o);
            if (isText(x, y)) {
                occ[k] = 1;
                break;
            }
        }
    }
    const gap = Math.max(2, Math.round((0.1 * cell) / step));
    let runs = 0;
    let last = -1e9;
    let inRun = false;
    for (let k = 0; k < bins; k++) {
        if (occ[k]) {
            if (!inRun && k - last > gap) runs++;
            inRun = true;
            last = k;
        } else inRun = false;
    }
    let on = 0;
    for (let k = 0; k < bins; k++) on += occ[k];
    return { runs, occ: on / Math.max(1, bins) };
}

// доля закрашенных точек в окне клетки (c, r); Hq: квадрат -> фото
function cellCoverage(Hq, at, r, c, n, margin) {
    let on = 0;
    for (let j = 0; j < n; j++)
        for (let i = 0; i < n; i++) {
            const du = margin + ((1 - 2 * margin) * (i + 0.5)) / n;
            const dv = margin + ((1 - 2 * margin) * (j + 0.5)) / n;
            const [x, y] = Hq((c + du) / COLS, (r + dv) / ROWS);
            on += at(Math.round(x), Math.round(y));
        }
    return on / (n * n);
}

// ───────────── главная функция ─────────────
export function scanImageData(img) {
    const fail = (reason) => ({ status: "unreadable", grid: [], issues: [{ row: null, column: null, reason }] });
    const { W, H, lum, chr, ink, outside, textCut } = prepare(img);
    const soft = softInk(lum, chr, outside, W, H);
    const at = (x, y) => (x >= 0 && y >= 0 && x < W && y < H ? ink[y * W + x] : 0);
    const atSoft = (x, y) => (x >= 0 && y >= 0 && x < W && y < H ? soft[y * W + x] : 0);
    const isText = (x, y) => x >= 0 && y >= 0 && x < W && y < H && lum[y * W + x] < textCut;

    // 1. ядро чернил: толстые штрихи (тексты и тонкие линии сетки отпадают)
    const tmin = Math.max(2, Math.round(0.002 * Math.max(W, H)));
    // для поиска контура: сначала убираем тонкие линии (печатная рамка, шрифт), потом замыкаем щели
    // между закрашенными клетками, потом оставляем только толстые штрихи
    const dilate = (mask, r3) => {
        const inv = new Uint8Array(W * H);
        for (let i = 0; i < inv.length; i++) inv[i] = mask[i] ? 0 : 1;
        const d = distanceTransform(inv, W, H);
        const out = new Uint8Array(W * H);
        for (let i = 0; i < out.length; i++) out[i] = d[i] <= r3 ? 1 : 0;
        return out;
    };
    const erode = (mask, r3) => {
        const d = distanceTransform(mask, W, H);
        const out = new Uint8Array(W * H);
        for (let i = 0; i < out.length; i++) out[i] = d[i] > r3 ? 1 : 0;
        return out;
    };
    const ro = Math.max(2, Math.round(0.0018 * Math.max(W, H))) * 3; // раскрытие: убирает линии тоньше ~2*ro
    const rc = Math.max(2, Math.round(0.004 * Math.max(W, H))) * 3; // замыкание щелей до ~2*rc
    const opened = dilate(erode(ink, ro), ro);
    const closed = erode(dilate(opened, rc), rc);
    const dt = distanceTransform(closed, W, H);
    const core = new Uint8Array(W * H);
    for (let i = 0; i < core.length; i++) core[i] = dt[i] >= tmin * 3 ? 1 : 0;
    const comp = largestComponent(core, W, H);
    if (!comp || comp.xs.length < 2000) return fail("No maze found in the photo.");

    // 2. грубые углы: экстремумы по диагоналям
    let tl = 0;
    let tr = 0;
    let br = 0;
    let bl = 0;
    const { xs, ys } = comp;
    for (let k = 1; k < xs.length; k++) {
        if (xs[k] + ys[k] < xs[tl] + ys[tl]) tl = k;
        if (xs[k] - ys[k] > xs[tr] - ys[tr]) tr = k;
        if (xs[k] + ys[k] > xs[br] + ys[br]) br = k;
        if (xs[k] - ys[k] < xs[bl] - ys[bl]) bl = k;
    }
    let corners = [tl, tr, br, bl].map((k) => [xs[k], ys[k]]);

    // 3. уточнение: прямые по внешним краям четырёх сторон
    const lines = [];
    for (let i = 0; i < 4; i++) {
        const ln = fitOuterLine(comp, corners[i], corners[(i + 1) % 4]);
        if (!ln) return fail("The maze outline is not clear.");
        lines.push(ln);
    }
    let shifts = lines.map(() => tmin);
    let quad = quadFromLines(lines, shifts);
    if (!quad) return fail("The maze outline is not clear.");

    // 4. тонкий маркер: внешний край чернил лежит внутри рамки сетки; меряем толщину рамки и сдвигаем наружу
    const dims = (q) => ({ w: (len(sub(q[1], q[0])) + len(sub(q[2], q[3]))) / 2, h: (len(sub(q[3], q[0])) + len(sub(q[2], q[1]))) / 2 });
    {
        const d = dims(quad);
        const cell = Math.min(d.w, d.h) / (d.w < d.h ? COLS : COLS);
        const widths = [];
        for (let i = 0; i < 4; i++) {
            const P0 = quad[i];
            const P1 = quad[(i + 1) % 4];
            const L = len(sub(P1, P0));
            const u = [(P1[0] - P0[0]) / L, (P1[1] - P0[1]) / L];
            const n = [u[1], -u[0]];
            for (const s of [0.2, 0.35, 0.5, 0.65, 0.8]) {
                const bx = P0[0] + u[0] * L * s;
                const by = P0[1] + u[1] * L * s;
                let first = -1;
                let end = -1;
                for (let o = 0; o < 1.4 * cell; o += 0.7) {
                    const x = Math.round(bx - n[0] * o);
                    const y = Math.round(by - n[1] * o);
                    if (at(x, y)) {
                        if (first < 0) first = o;
                        end = o;
                    } else if (first >= 0 && o - end > 0.1 * cell) break;
                }
                if (first >= 0 && first < 0.5 * cell) widths.push(end - first);
            }
        }
        if (widths.length) {
            widths.sort((a, b) => a - b);
            const wp = widths[widths.length >> 1];
            const extra = clamp((cell - wp) / 2, 0, 0.32 * cell);
            shifts = shifts.map((s) => s + extra);
            quad = quadFromLines(lines, shifts);
            if (!quad) return fail("The maze outline is not clear.");
        }
    }

    // 5. ориентация листа: подписи A-O (15 штук) сверху и 01-21 (21 штука) слева
    let rotUsed = 0;
    {
        const d = dims(quad);
        const cell = Math.min(d.w, d.h) / COLS;
        const outwardOf = (i) => {
            const P0 = quad[i];
            const P1 = quad[(i + 1) % 4];
            const L = len(sub(P1, P0));
            return [(P1[1] - P0[1]) / L, -(P1[0] - P0[0]) / L];
        };
        const lab = [0, 1, 2, 3].map((i) => labelRuns(quad, outwardOf(i), cell, [quad[i], quad[(i + 1) % 4]], isText));
        const runs = lab.map((l) => l.runs);
        const occ = lab.map((l) => l.occ);
        // сторона i соединяет угол i и i+1; угол k лежит между сторонами k-1 и k
        // левый верхний угол k: сторона k (сверху, по часовой) несёт 15 подписей-букв, сторона k-1 (слева) 21 номер
        let bestK = -1;
        let bestScore = 7;
        for (let k = 0; k < 4; k++) {
            const sc = Math.abs(runs[k] - COLS) + Math.abs(runs[(k + 3) % 4] - ROWS);
            if (sc < bestScore) ((bestScore = sc), (bestK = k));
        }
        if (bestK < 0) {
            // подписи плохо читаются (мелко/размыто): берём пару соседних сторон с самым плотным текстом,
            // если она заметно плотнее двух остальных
            // сторона, сплошь залитая тёмным (край листа/стол), подписью не считается
            const ok = occ.map((v) => v > 0.02 && v < 0.8);
            const d = occ.map((v, i) => (ok[i] ? v : 0));
            let bk = -1;
            let bs = 0;
            for (let k = 0; k < 4; k++) {
                const here = d[k] + d[(k + 3) % 4];
                const rest = d[(k + 1) % 4] + d[(k + 2) % 4];
                if (ok[k] && ok[(k + 3) % 4] && here > 2 * rest && here > bs) ((bs = here), (bk = k));
            }
            bestK = bk;
        }
        let rot = 0; // на сколько позиций сдвигаем начало отсчёта, чтобы угол 0 стал левым верхним
        if (bestK >= 0) {
            rot = bestK;
            // от левого верхнего угла по часовой стрелке первая сторона (верх) должна быть короткой (15 клеток)
            const q = [0, 1, 2, 3].map((i) => quad[(i + rot) % 4]);
            if (len(sub(q[1], q[0])) > len(sub(q[2], q[1]))) rot = -1;
        }
        if (rot < 0 || bestK < 0) {
            // подписей не видно: считаем лист портретным, верх вверху
            const q = quad;
            const top = len(sub(q[1], q[0]));
            const side = len(sub(q[2], q[1]));
            rot = top <= side ? 0 : 1;
            // выбираем из двух вариантов (0° / 180°) тот, где угол 0 выше на экране
            const q2 = [0, 1, 2, 3].map((i) => quad[(i + rot) % 4]);
            const ctr = [(q2[0][0] + q2[2][0]) / 2, (q2[0][1] + q2[2][1]) / 2];
            if (q2[0][1] > ctr[1]) rot = (rot + 2) % 4;
        }
        quad = [0, 1, 2, 3].map((i) => quad[(i + rot) % 4]);
        rotUsed = rot;
    }

    // 5b. подгонка сторон: клетки рамки должны быть закрашены как можно полнее (убирает сдвиг в доли клетки)
    {
        const lines2 = [0, 1, 2, 3].map((i) => lines[(i + rotUsed) % 4]);
        let sh = [0, 1, 2, 3].map((i) => shifts[(i + rotUsed) % 4]);
        const d0 = dims(quad);
        const cell = d0.w / COLS;
        const ringCells = [
            Array.from({ length: COLS - 2 }, (_, k) => [0, k + 1]),
            Array.from({ length: ROWS - 2 }, (_, k) => [k + 1, COLS - 1]),
            Array.from({ length: COLS - 2 }, (_, k) => [ROWS - 1, k + 1]),
            Array.from({ length: ROWS - 2 }, (_, k) => [k + 1, 0]),
        ];
        const score = (q, side) => {
            const Hq = homography(q);
            let sum = 0;
            for (const [r, c] of ringCells[side]) sum += cellCoverage(Hq, at, r, c, 6, 0.17);
            return sum / ringCells[side].length;
        };
        for (let pass = 0; pass < 2; pass++)
            for (let side = 0; side < 4; side++) {
                // среди сдвигов с почти максимальной закраской берём середину плато (для сплошной закраски плато широкое)
                const scores = [];
                for (let k = -6; k <= 6; k++) {
                    const trial = sh.slice();
                    trial[side] += k * 0.04 * cell;
                    const q = quadFromLines(lines2, trial);
                    scores.push(q ? score(q, side) : -1);
                }
                const top = Math.max(...scores);
                const ks = scores.map((v, i) => (v >= top - 0.02 ? i - 6 : null)).filter((v) => v !== null);
                // непрерывный отрезок плато вокруг максимума
                const iMax = scores.indexOf(top) - 6;
                let lo = iMax;
                let hi = iMax;
                while (ks.includes(lo - 1)) lo--;
                while (ks.includes(hi + 1)) hi++;
                const bestD = ((lo + hi) / 2) * 0.04 * cell;
                sh[side] += bestD;
            }
        const q = quadFromLines(lines2, sh);
        if (q) quad = q;
    }

    // 5c. подгонка углов: наклон сторон при сильной перспективе мог сместить угол сетки на долю клетки
    {
        const d = dims(quad);
        const cell = d.w / COLS;
        const ring = [];
        for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) if (r === 0 || c === 0 || r === ROWS - 1 || c === COLS - 1) ring.push([r, c]);
        const score = (q) => {
            const Hq = homography(q);
            let sum = 0;
            for (const [r, c] of ring) sum += cellCoverage(Hq, at, r, c, 5, 0.17);
            return sum / ring.length;
        };
        const steps = 7;
        for (let round = 0; round < 2; round++)
            for (let i = 0; i < 4; i++)
                for (const axis of [0, 1]) {
                    const vals = [];
                    for (let k = -steps; k <= steps; k++) {
                        const q = quad.map((p) => p.slice());
                        q[i][axis] += k * 0.04 * cell;
                        vals.push(score(q));
                    }
                    const top = Math.max(...vals);
                    const iMax = vals.indexOf(top);
                    let lo = iMax;
                    let hi = iMax;
                    while (lo > 0 && vals[lo - 1] >= top - 0.01) lo--;
                    while (hi < vals.length - 1 && vals[hi + 1] >= top - 0.01) hi++;
                    quad[i][axis] += ((lo + hi) / 2 - steps) * 0.04 * cell;
                }
    }

    // 6. измеряем клетки
    const Hm = homography(quad);
    const cov = [];
    for (let r = 0; r < ROWS; r++) {
        const row = [];
        for (let c = 0; c < COLS; c++) row.push(cellCoverage(Hm, at, r, c, 8, 0.17));
        cov.push(row);
    }

    // порог: по медиане закрашенности клеток рамки (они обязаны быть стеной)
    const ring = [];
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) if (r === 0 || c === 0 || r === ROWS - 1 || c === COLS - 1) ring.push(cov[r][c]);
    ring.sort((a, b) => a - b);
    const ringMed = ring[ring.length >> 1];
    if (ringMed < 0.25) return fail("The outer wall of the maze is not clear.");
    const T = clamp(0.55 * ringMed, 0.28, 0.55);

    // 7. классификация
    const cellInk = (r, c) => (du, dv) => {
        const [x, y] = Hm((c + 0.5 + du) / COLS, (r + 0.5 + dv) / ROWS);
        return atSoft(Math.round(x), Math.round(y));
    };
    const covSoft = (r, c) => cellCoverage(Hm, atSoft, r, c, 8, 0.17);
    const grid = [];
    const issues = [];
    for (let r = 0; r < ROWS; r++) {
        let line = "";
        for (let c = 0; c < COLS; c++) {
            const v = cov[r][c];
            let ch = ".";
            if (v >= 0.85 * ringMed) ch = "W";
            else if (v >= 0.05 || covSoft(r, c) >= 0.04) {
                ch = classifyMid(cellInk(r, c));
                if (ch === "." && v >= 0.6 * T) ch = "?"; // что-то есть, но непонятно что
                if (ch === "?") issues.push({ row: r + 1, column: c + 1, reason: "Unclear mark." });
            }
            line += ch;
        }
        grid.push(line);
    }
    return {
        status: issues.length ? "needs_review" : "ok",
        grid,
        issues,
        debug: { quad, ringMed, T, tmin, cov, cellInk },
    };
}

// клетка закрашена не полностью: конец/угол стены (штрих через центр), значок или шум.
// Стена всегда проходит через центр клетки к соседней; значки ▢ ◯ центр оставляют пустым; X даёт диагонали.
export function classifyMid(ink) {
    const hit = (du, dv, rad = 0.03) => {
        for (const [a, b] of [[0, 0], [rad, 0], [-rad, 0], [0, rad], [0, -rad]]) if (ink(du + a, dv + b)) return true;
        return false;
    };
    let cn = 0;
    let ct = 0;
    for (let a = -0.08; a <= 0.081; a += 0.04)
        for (let b = -0.08; b <= 0.081; b += 0.04) {
            ct++;
            cn += ink(a, b) ? 1 : 0;
        }
    const center = cn / ct > 0.5;
    // протяжённость сплошного чернильного штриха от центра (разрыв > 0.04 обрывает: соседняя стена не считается)
    const reach = (dx, dy, maxS) => {
        let e = 0;
        let gap = 0;
        for (let s = 0.04; s <= maxS; s += 0.02) {
            if (hit(dx * s, dy * s)) ((e = s), (gap = 0));
            else if (++gap > 2) break;
        }
        return e;
    };
    const k = Math.SQRT1_2;
    // дальше 0.38 от центра идёт зона соседних клеток: стена рядом не должна влиять
    const maxAxis = Math.max(reach(1, 0, 0.38), reach(-1, 0, 0.38), reach(0, 1, 0.38), reach(0, -1, 0.38));
    const maxDiag = Math.max(reach(k, k, 0.54), reach(-k, k, 0.54), reach(k, -k, 0.54), reach(-k, -k, 0.54));
    if (center) {
        if (maxAxis >= 0.34) return "W"; // штрих через центр доходит до края клетки: стена
        if (maxDiag >= maxAxis + 0.14) return "X"; // диагонали заметно длиннее осей
        if (maxAxis >= 0.15) return "W"; // пятно: одиночная стена-точка
    }
    const sym = classifySymbol(ink);
    if (sym !== ".") return sym;
    return center ? "?" : ".";
}

// значок в клетке: X, ▢, ◯ или "." (шум). ink(du, dv): du,dv в долях клетки от центра.
// Сопоставляем с шаблонами разных размеров, толщин и сдвигов; соседние стены у края клетки не учитываем.
const SYM_N = 22;
const SYM_R = 0.4;
export function classifySymbol(ink) {
    const M = new Uint8Array(SYM_N * SYM_N);
    const U = new Float32Array(SYM_N);
    let inkCount = 0;
    for (let i = 0; i < SYM_N; i++) U[i] = -SYM_R + ((2 * SYM_R) * (i + 0.5)) / SYM_N;
    for (let j = 0; j < SYM_N; j++)
        for (let i = 0; i < SYM_N; i++) {
            const v = ink(U[i], U[j]) ? 1 : 0;
            M[j * SYM_N + i] = v;
            inkCount += v;
        }
    if (inkCount < 6) return ".";
    const shapes = {
        "X": (x, y, s, w) => Math.abs(x) <= s && Math.abs(y) <= s && Math.abs(Math.abs(x) - Math.abs(y)) * Math.SQRT1_2 <= w / 2,
        "▢": (x, y, s, w) => Math.max(Math.abs(x), Math.abs(y)) >= s - w / 2 && Math.max(Math.abs(x), Math.abs(y)) <= s + w / 2,
        "◯": (x, y, s, w) => Math.abs(Math.hypot(x, y) - s) <= w / 2,
    };
    let best = 0;
    let bestCh = ".";
    for (const [ch, f] of Object.entries(shapes))
        for (const sz of [0.2, 0.24, 0.28, 0.32, 0.36])
            for (const w of [0.07, 0.1, 0.14])
                for (const ox of [-0.06, -0.03, 0, 0.03, 0.06])
                    for (const oy of [-0.06, -0.03, 0, 0.03, 0.06]) {
                        let inter = 0;
                        let tmpl = 0;
                        for (let j = 0; j < SYM_N; j++)
                            for (let i = 0; i < SYM_N; i++) {
                                const t = f(U[i] - ox, U[j] - oy, sz, w);
                                if (t) tmpl++;
                                if (t && M[j * SYM_N + i]) inter++;
                            }
                        const union = tmpl + inkCount - inter;
                        const iou = union ? inter / union : 0;
                        if (iou > best) ((best = iou), (bestCh = ch));
                    }
    return best >= 0.3 ? bestCh : ".";
}

// ───────────── обёртка для браузера ─────────────
export async function scanImageFile(file, maxSide = 1500) {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const cv = document.createElement("canvas");
    cv.width = Math.round(bmp.width * k);
    cv.height = Math.round(bmp.height * k);
    const ctx = cv.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0, cv.width, cv.height);
    return scanImageData(ctx.getImageData(0, 0, cv.width, cv.height));
}
