import { FLIP, spriteFrames } from "./mazeSprites";

// Рисует лабиринт процедурно (стены "трубами" по 1/3 клетки). Когда будут PNG-тайлы, заменить buildLayer.
export class MazeRenderer {
    constructor(canvas, assets) {
        this.cv = canvas;
        this.ctx = canvas.getContext("2d");
        this.assets = assets || {}; // { runner, chasers: [asset] }; asset = { avatar, idle, walk, hit, color, letter }
        this.layer = document.createElement("canvas");
        this.gem = document.createElement("canvas");
        this.marks = [];
        this.reduced = false;
    }

    // areaH: высота области, в которую вписываем лабиринт (в превью оставляем место под панель)
    resize(w, h, dpr, game, areaH = h) {
        if (!(w > 0 && h > 0)) return;
        this.dpr = dpr;
        this.cv.width = this.layer.width = Math.round(w * dpr);
        this.cv.height = this.layer.height = Math.round(h * dpr);
        this.cell = Math.min(w / game.cols, areaH / game.rows);
        this.ox = (w - this.cell * game.cols) / 2;
        this.oy = (areaH - this.cell * game.rows) / 2;
        this.game = game;
        this.buildLayer(game);
        this.buildGem();
    }

    buildLayer(g) {
        const x = this.layer.getContext("2d");
        const { cell, ox, oy } = this;
        x.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        x.clearRect(0, 0, this.layer.width, this.layer.height);
        x.fillStyle = "#f4f6f3";
        x.fillRect(ox, oy, cell * g.cols, cell * g.rows);
        x.strokeStyle = "rgba(110,150,175,0.22)";
        x.lineWidth = 1;
        x.beginPath();
        for (let c = 0; c <= g.cols; c++) (x.moveTo(ox + c * cell, oy), x.lineTo(ox + c * cell, oy + g.rows * cell));
        for (let r = 0; r <= g.rows; r++) (x.moveTo(ox, oy + r * cell), x.lineTo(ox + g.cols * cell, oy + r * cell));
        x.stroke();

        const isW = (c, r) => g.cells[r]?.[c] === "W";
        const pass = (color, width) => {
            x.strokeStyle = color;
            x.lineWidth = width;
            x.lineCap = "round";
            x.lineJoin = "round";
            x.beginPath();
            for (let r = 0; r < g.rows; r++)
                for (let c = 0; c < g.cols; c++) {
                    if (!isW(c, r)) continue;
                    const cx = ox + (c + 0.5) * cell;
                    const cy = oy + (r + 0.5) * cell;
                    x.moveTo(cx, cy);
                    x.lineTo(cx, cy);
                    if (isW(c + 1, r)) (x.moveTo(cx, cy), x.lineTo(cx + cell, cy));
                    if (isW(c, r + 1)) (x.moveTo(cx, cy), x.lineTo(cx, cy + cell));
                }
            x.stroke();
        };
        const w = cell / 3;
        pass("#8d949b", w);
        pass("#c9ced2", w * 0.7);
        pass("#eef0f1", w * 0.38);
        pass("#f0a030", w * 0.2);
    }

    buildGem() {
        const s = Math.max(8, Math.round(this.cell * 0.55 * this.dpr));
        this.gem.width = this.gem.height = s;
        const x = this.gem.getContext("2d");
        const p = (a, b) => [a * s, b * s];
        x.beginPath();
        [p(0.5, 0.04), p(0.82, 0.3), p(0.82, 0.7), p(0.5, 0.96), p(0.18, 0.7), p(0.18, 0.3)].forEach(([a, b], i) =>
            i ? x.lineTo(a, b) : x.moveTo(a, b)
        );
        x.closePath();
        const gr = x.createLinearGradient(0, 0, s, s);
        gr.addColorStop(0, "#8ff0ff");
        gr.addColorStop(1, "#1b6ff0");
        x.fillStyle = gr;
        x.fill();
        x.lineWidth = Math.max(1, s * 0.07);
        x.strokeStyle = "#0a3aa8";
        x.stroke();
        x.fillStyle = "rgba(255,255,255,0.65)";
        x.fillRect(s * 0.36, s * 0.26, s * 0.1, s * 0.34);
    }

    draw(g, now) {
        if (!this.cell || g !== this.game) return;
        const x = this.ctx;
        const { cell, ox, oy } = this;
        x.setTransform(1, 0, 0, 1, 0, 0);
        x.clearRect(0, 0, this.cv.width, this.cv.height);
        x.drawImage(this.layer, 0, 0);
        x.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

        const gs = cell * 0.55;
        for (const k of g.gems) {
            const c = k % g.cols;
            const r = (k / g.cols) | 0;
            x.drawImage(this.gem, ox + (c + 0.5) * cell - gs / 2, oy + (r + 0.5) * cell - gs / 2, gs, gs);
        }

        // функции: □ заморозка, О двойная скорость
        const pu = g.pickups || g.pickupInit;
        for (const [k, type] of pu) {
            const cx = ox + ((k % g.cols) + 0.5) * cell;
            const cy = oy + (((k / g.cols) | 0) + 0.5) * cell;
            const s = cell * 0.34;
            x.lineWidth = Math.max(2, cell * 0.09);
            x.strokeStyle = type === "freeze" ? "#2a9df4" : "#f08a24";
            x.fillStyle = type === "freeze" ? "rgba(120,200,255,0.35)" : "rgba(255,190,100,0.35)";
            x.beginPath();
            if (type === "freeze") x.rect(cx - s, cy - s, s * 2, s * 2);
            else x.arc(cx, cy, s * 1.05, 0, Math.PI * 2);
            x.fill();
            x.stroke();
        }

        g.worms.forEach((w, i) => {
            const cx = ox + (w.c + 0.5) * cell;
            const cy = oy + (w.r + 0.5) * cell;
            const R = cell * 0.46;
            const gr = x.createRadialGradient(cx, cy, 0, cx, cy, R);
            gr.addColorStop(0, "#2a0a4a");
            gr.addColorStop(0.6, "#8a2be2");
            gr.addColorStop(1, "#e060ff");
            x.fillStyle = gr;
            x.beginPath();
            x.arc(cx, cy, R, 0, Math.PI * 2);
            x.fill();
            x.strokeStyle = "rgba(255,255,255,0.7)";
            x.lineWidth = Math.max(1, cell * 0.06);
            x.beginPath();
            const a0 = this.reduced ? i : now / 400 + i * 2;
            x.arc(cx, cy, R * 0.6, a0, a0 + 3.4);
            x.stroke();
        });

        if (g.runner) {
            g.chasers.forEach((ch, i) =>
                this.borf(g, ch, this.assets.chasers?.[i], now, g.freezeT > 0 ? "#2a9df4" : "#e5483c", false)
            );
            this.borf(g, g.runner, this.assets.runner, now, g.boostT > 0 ? "#ffd84a" : "#2fd16a", true);
        }

        if (this.marks.length) {
            x.strokeStyle = "#ff3b30";
            x.fillStyle = "rgba(255,59,48,0.25)";
            x.lineWidth = Math.max(2, cell * 0.08);
            for (const { c, r } of this.marks) {
                x.fillRect(ox + c * cell, oy + r * cell, cell, cell);
                x.strokeRect(ox + c * cell + 1, oy + r * cell + 1, cell - 2, cell - 2);
            }
        }
    }

    // клетка под точкой (координаты в CSS-пикселях относительно canvas)
    cellAt(px, py, g) {
        const c = Math.floor((px - this.ox) / this.cell);
        const r = Math.floor((py - this.oy) / this.cell);
        return c >= 0 && r >= 0 && c < g.cols && r < g.rows ? { c, r } : null;
    }

    // стоит: idle, едет: walk, пойман: hit. Вверх и вправо кадр как есть, вниз и влево отражён (см. FLIP).
    borf(g, m, a, now, ring, isRunner) {
        const x = this.ctx;
        let p = g.pos(m);
        const q = m.prev;
        if (q && Math.abs(p.x - q.x) + Math.abs(p.y - q.y) < 1) {
            // не сглаживать телепорт
            p = { x: q.x + (p.x - q.x) * g.alpha, y: q.y + (p.y - q.y) * g.alpha };
        }
        const cx = this.ox + (p.x + (m.sx || 0)) * this.cell;
        const cy = this.oy + (p.y + (m.sy || 0)) * this.cell;
        const S = this.cell;

        x.fillStyle = ring + "55";
        x.strokeStyle = ring;
        x.lineWidth = Math.max(1.5, this.cell * 0.07);
        x.beginPath();
        x.arc(cx, cy, S * 0.5, 0, Math.PI * 2);
        x.fill();
        x.stroke();

        const moving = m.d >= 0;
        const kind = isRunner && g.status === "caught" ? "hit" : moving ? "walk" : "idle";
        const img = a?.[kind];
        if (!img) {
            x.fillStyle = a?.color || "#888";
            x.beginPath();
            x.arc(cx, cy, S * 0.36, 0, Math.PI * 2);
            x.fill();
            return;
        }
        const n = spriteFrames(img);
        const fw = img.naturalWidth / n;
        const frame = n > 1 && kind === "walk" ? Math.floor(now / 110) % n : 0;
        const bob = n === 1 && kind === "walk" && !this.reduced ? Math.sin(now / 90) * S * 0.04 : 0;
        const box = S * 1.05;
        const k = box / Math.max(fw, img.naturalHeight);
        const w = fw * k;
        const h = img.naturalHeight * k;
        x.imageSmoothingEnabled = false;
        x.save();
        x.translate(cx, cy + bob);
        if (FLIP[moving ? m.d : m.face]) x.scale(-1, 1);
        x.drawImage(img, frame * fw, 0, fw, img.naturalHeight, -w / 2, -h / 2, w, h);
        x.restore();
    }
}
