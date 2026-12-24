import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import api from "../../api"; // поправить путь под проект
import frameImg from "./maze-frame.webp";
import knobImg from "./maze-knob.webp";
import { sfx } from "./mazeAudio";
import { FIELD_GUIDE_URL, TEMPLATE_URL } from "./mazeData";
import { MazeGame, STEP, mulberry32 } from "./mazeEngine";
import { MazeRenderer } from "./mazeRender";
import { scanImageFile } from "./mazeScan";
import { loadBorfSprites } from "./mazeSprites";
import {
    Big,
    Board,
    Box,
    Btn,
    Btns,
    C,
    MONO,
    MazeCard,
    Note,
    Overlay,
    Report,
    Row,
    Sprite,
    Stat,
    Title,
    diffLabel,
    fmt,
    fmtDate,
    statusLabel,
} from "./mazeUi";
import { validateGrid } from "./mazeValidate";

// Props: monster (полный объект из /api/monsters/:id), onExit, onChangeBorf. Контракт бэка: MAZE_API.md.

// ---------- раскладка рамки (maze-frame.webp, 858 x 1728): пиксели, замерены по прозрачным окнам ----------
const FW = 858;
const FH = 1728;
const box = (x, y, w, h) => ({ x: x / FW, y: y / FH, w: w / FW, h: h / FH });
const pct = (r) => ({ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` });
const LAYOUT = {
    topHole: box(126, 139, 607, 186),
    roomHole: box(89, 392, 682, 960),
    pad: box(225, 1407, 408, 266),
    pause: box(90, 1465, 160, 145),
    menu: box(608, 1465, 160, 145),
};
const DEBUG = false;
const CANVAS_PHASES = ["preview", "naming", "intro", "countdown", "playing", "paused", "caught", "cleared", "failed"];
const SPEEDS = [
    ["SLOW", 0.8],
    ["MEDIUM", 0.85],
    ["FAST", 1],
];

// кадры монстра из ответа API: у монстра SpriteAvatarUrl/SpriteIdleUrl/..., у охотника AvatarUrl/IdleUrl/...
const runnerUrls = (m) => ({
    avatar: m.SpriteAvatarUrl || m.ThumbUrl || m.ImageUrl,
    idle: m.SpriteIdleUrl,
    walk: m.SpriteWalkUrl,
    hit: m.SpriteHitUrl,
});
const chaserUrls = (c) => ({ avatar: c.AvatarUrl, idle: c.IdleUrl, walk: c.WalkUrl, hit: c.HitUrl });
const lsGet = (k) => {
    try {
        return localStorage.getItem(k);
    } catch {
        return null;
    }
};
const lsSet = (k, v) => {
    try {
        localStorage.setItem(k, v);
    } catch {
        /* ignore */
    }
};
const unlocksOf = (U) => ({ boost: !!U?.Boost, freeze: !!U?.Freeze });
const ALL = { boost: true, freeze: true };

export default function Maze({ monster, onExit, onChangeBorf }) {
    const name = monster.Name;
    const outerRef = useRef(null);
    const canvasRef = useRef(null);
    const gameRef = useRef(null);
    const rendRef = useRef(null);
    const assetsRef = useRef({ runner: null, chasers: [] });
    const phaseRef = useRef("menu");
    const cbRef = useRef({});
    const sessionRef = useRef(null);
    const simRef = useRef({ acc: 0, frame: 0, moves: [] });
    const swipeRef = useRef(null);
    const areaRef = useRef(1);
    const roomRef = useRef({ w: 0, h: 0 });
    const boardBackRef = useRef("menu");
    const fileRef = useRef(null);

    const [speed, setSpeed] = useState(() => SPEEDS.find((s) => s[1] === Number(lsGet("maze:speed")))?.[1] ?? 0.85);
    const speedRef = useRef(speed);
    speedRef.current = speed;

    const pickSpeed = (v) => {
        lsSet("maze:speed", String(v));
        setSpeed(v);
    };

    const [sz, setSz] = useState({ w: 0, h: 0 });
    const [ready, setReady] = useState(false);
    const [phase, setPhase] = useState("menu");
    const [count, setCount] = useState(3);
    const [goFlash, setGoFlash] = useState(false);
    const [gems, setGems] = useState(0);
    const [sec, setSec] = useState(0);
    const [lives, setLives] = useState(3);
    const [fx, setFx] = useState("");
    const [caughtBy, setCaughtBy] = useState(0);
    const [result, setResult] = useState(null);
    const [toast, setToast] = useState("");
    const [busy, setBusy] = useState(false);
    const [me, setMe] = useState(null);
    const [list, setList] = useState({ tab: "mine", items: [], loading: false });
    const [maze, setMaze] = useState(null);
    const [draft, setDraft] = useState(null); // { cells: char[][], id, title }
    const [prog, setProg] = useState(0);
    const [tool, setTool] = useState("W"); // W стена, . стереть, X, ▢, ◯
    const toolRef = useRef("W");
    toolRef.current = tool;
    const [board, setBoard] = useState(null);
    const [muted, setMuted] = useState(sfx.isMuted());
    const [reduced, setReduced] = useState(lsGet("maze:reduced") === "1");
    const touchRef = useRef(null);
    const knobRef = useRef(null);

    const go = useCallback((p) => {
        phaseRef.current = p;
        setPhase(p);
    }, []);
    const say = (t) => setToast(t);

    // ---------- размеры ----------
    useEffect(() => {
        const el = outerRef.current;
        const vv = window.visualViewport;
        const fit = () => {
            const a = document.activeElement;
            if (a?.tagName === "INPUT" && a.type !== "file") return; // клавиатура не должна сжимать рамку
            const r = el.getBoundingClientRect();
            const vw = vv ? vv.width * vv.scale : window.innerWidth;
            const vh = vv ? vv.height * vv.scale : window.innerHeight;
            const aw = Math.min(el.clientWidth, vw - Math.max(0, r.left));
            const ah = Math.min(el.clientHeight, vh - Math.max(0, r.top));
            const w = Math.max(0, Math.floor(Math.min(aw, ah * (FW / FH))));
            setSz({ w, h: w * (FH / FW) });
        };
        const ro = new ResizeObserver(fit);
        ro.observe(el);
        vv?.addEventListener("resize", fit);
        window.addEventListener("resize", fit);
        return () => {
            ro.disconnect();
            vv?.removeEventListener("resize", fit);
            window.removeEventListener("resize", fit);
        };
    }, []);
    const roomW = sz.w * LAYOUT.roomHole.w;
    const roomH = sz.h * LAYOUT.roomHole.h;
    roomRef.current = { w: roomW, h: roomH };

    const refit = useCallback(() => {
        const rend = rendRef.current;
        const g = gameRef.current;
        const { w, h } = roomRef.current;
        if (rend && g && w > 0) rend.resize(w, h, Math.min(window.devicePixelRatio || 1, 2), g, h * areaRef.current);
    }, []);

    // ---------- бегун и профиль ----------
    useEffect(() => {
        let off = false;
        loadBorfSprites(runnerUrls(monster), name, C.green).then((a) => {
            if (off) return;
            assetsRef.current.runner = a;
            setReady(true);
        });
        api.getMazeMe()
            .then((r) => !off && setMe(r))
            .catch(() => {});
        return () => {
            off = true;
        };
    }, [monster, name]);

    // ---------- цикл: фиксированный шаг 60 Гц ----------
    useEffect(() => {
        if (!ready || !canvasRef.current) return;
        const rend = new MazeRenderer(canvasRef.current, assetsRef.current);
        rendRef.current = rend;
        let raf;
        let last = performance.now();
        const tick = (now) => {
            const dt = Math.min(0.1, (now - last) / 1000);
            last = now;
            const g = gameRef.current;
            const sim = simRef.current;
            rend.reduced = reducedRef.current;
            if (g && phaseRef.current === "playing") {
                sim.acc += dt * speedRef.current;
                while (sim.acc >= STEP && phaseRef.current === "playing") {
                    for (const m of [g.runner, ...g.chasers]) m.prev = g.pos(m);
                    g.update(STEP);
                    sim.frame++;
                    sim.acc -= STEP;
                }
                g.alpha = sim.acc / STEP;
                setSec(Math.floor(g.time));
                setGems(g.collected);
                setFx(
                    g.freezeT > 0
                        ? `FREEZE ${Math.ceil(g.freezeT)}`
                        : g.boostT > 0
                          ? `SPEED ${Math.ceil(g.boostT)}`
                          : ""
                );
            }
            if (g) rend.draw(g, now);
            raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        refit();
        return () => cancelAnimationFrame(raf);
    }, [ready, refit]);
    const reducedRef = useRef(reduced);
    reducedRef.current = reduced;

    useEffect(() => {
        areaRef.current = phase === "preview" || phase === "naming" ? 0.7 : 1;
        refit();
    }, [phase, roomW, roomH, ready, refit]);

    // ---------- превью рисунка ----------
    const rows = useMemo(() => draft?.cells.map((r) => r.join("")), [draft]);
    const check = useMemo(() => (rows ? validateGrid(rows, { unlocks: unlocksOf(me?.Unlocks) }) : null), [rows, me]);
    useEffect(() => {
        if (phase !== "preview" || !rows || !rendRef.current) return;
        gameRef.current = new MazeGame(rows, {}, { unlocks: ALL });
        rendRef.current.marks = check?.marks || [];
        refit();
    }, [phase, rows, check, ready, refit]);
    useEffect(() => {
        if (rendRef.current && phase !== "preview") rendRef.current.marks = [];
    }, [phase]);

    // ---------- забег ----------
    cbRef.current.caught = (i, status) => {
        setLives(gameRef.current.lives);
        setCaughtBy(i);
        sfx.play("blow");
        if (status === "failed") cbRef.current.finish(false);
        else go("caught");
    };
    cbRef.current.finish = async (ok) => {
        const g = gameRef.current;
        const s = sessionRef.current;
        if (!s) return;
        sessionRef.current = null;
        const secs = Math.round(g.time * 100) / 100;
        const bonus = ok ? Math.max(0, 3000 - Math.round(secs * 10)) : 0;
        const local = {
            ok,
            secs,
            gems: g.collected,
            total: g.totalGems,
            lives: g.lives,
            score: g.collected * 10 + bonus,
            test: s.test,
            loading: true,
        };
        setResult(local);
        go(ok ? "cleared" : "failed");
        try {
            const res = await api.finishMazeSession(s.maze.Id, s.SessionId, {
                result: ok ? "cleared" : "failed",
                seconds: secs,
                gems: g.collected,
                lives_lost: 3 - g.lives,
                frames: simRef.current.frame,
                moves: simRef.current.moves,
            });
            const best = res?.Best ?? null;
            setResult({
                ...local,
                loading: false,
                record: !!res?.Record,
                rank: res?.Rank,
                total_players: res?.Total,
                best,
                behind: ok && best ? Math.max(0, secs - best) : 0,
                score: res?.Score ?? local.score,
                mazesCompleted: res?.MazesCompleted,
                mazeStatus: res?.MazeStatus,
            });
            if (res?.MazeStatus) setMaze((m) => (m ? { ...m, Status: res.MazeStatus } : m));
            if (res?.Record) sfx.play("mint", { volume: 0.8 });
        } catch {
            setResult({ ...local, loading: false, unsaved: true });
        }
    };

    const beginSession = async (m, { test, skipIntro } = {}) => {
        setBusy(true);
        try {
            const s = await api.startMazeSession(m.Id, monster.Id, test);
            if (!s?.SessionId) throw new Error("bad session");
            const chs = [...(s.Chasers || [])].slice(0, 3);
            while (chs.length < 3) chs.push({ Name: "???", BorfologistId: "" });
            assetsRef.current.chasers = await Promise.all(
                chs.map((c, i) => loadBorfSprites(chaserUrls(c), c.Name, ["#e6b422", "#2f7ff0", "#5da02e"][i]))
            );
            const g = new MazeGame(
                m.Grid,
                {
                    onGem: () => sfx.play("eat", { volume: 0.3, minGap: 0.06 }),
                    onCaught: (i, st) => cbRef.current.caught(i, st),
                    onClear: () => cbRef.current.finish(true),
                    onPickup: () => sfx.play("click"),
                },
                { rng: mulberry32(s.Seed), unlocks: ALL }
            );
            if (!g.playable) throw new Error("bad maze");
            sessionRef.current = { ...s, chasers: chs, test: !!test, maze: m };
            gameRef.current = g;
            simRef.current = { acc: 0, frame: 0, moves: [] };
            setGems(0);
            setSec(0);
            setLives(3);
            setFx("");
            setResult(null);
            setMaze(m);
            go(skipIntro ? "countdown" : "intro");
        } catch {
            say("COULD NOT START. TRY AGAIN");
        } finally {
            setBusy(false);
        }
    };
    const startRun = () => {
        sfx.unlock();
        go("countdown");
    };
    const retry = () => beginSession(maze, { test: sessionRef.current?.test ?? result?.test, skipIntro: true });

    useEffect(() => {
        if (phase !== "countdown") return;
        let n = 3;
        setCount(3);
        const id = setInterval(() => {
            n--;
            if (n > 0) return setCount(n);
            clearInterval(id);
            simRef.current.acc = 0;
            go("playing");
            setGoFlash(true);
            setTimeout(() => setGoFlash(false), 700);
        }, 1000);
        return () => clearInterval(id);
    }, [phase, go]);

    useEffect(() => {
        if (phase !== "caught") return;
        const id = setTimeout(() => {
            gameRef.current.resume();
            go("countdown");
        }, 5000);
        return () => clearTimeout(id);
    }, [phase, go]);

    useEffect(() => {
        if (!toast) return;
        const id = setTimeout(() => setToast(""), 1800);
        return () => clearTimeout(id);
    }, [toast]);

    const togglePause = useCallback(() => {
        if (phaseRef.current === "playing") go("paused");
        else if (phaseRef.current === "paused") {
            simRef.current.acc = 0;
            go("playing");
        }
    }, [go]);
    useEffect(() => {
        const onHide = () => document.hidden && phaseRef.current === "playing" && go("paused");
        document.addEventListener("visibilitychange", onHide);
        return () => document.removeEventListener("visibilitychange", onHide);
    }, [go]);

    // ---------- управление ----------
    const press = useCallback((d) => {
        if (phaseRef.current !== "playing") return;
        const g = gameRef.current;
        if (!g || g.runner.want === d || (g.runner.want < 0 && g.runner.d === d)) return;
        simRef.current.moves.push({ f: simRef.current.frame, d });
        g.turn(d);
    }, []);

    const moveKnob = (x, y) => {
        if (knobRef.current) knobRef.current.style.transform = `translate(${x}px, ${y}px)`;
    };
    const stick = (e) => {
        const r = e.currentTarget.getBoundingClientRect();
        const unit = r.width / 408; // пиксель рамки на экране
        let dx = e.clientX - (r.left + r.width / 2);
        let dy = e.clientY - (r.top + r.height / 2);
        const dist = Math.hypot(dx, dy);
        const max = 45 * unit; // ход кружка
        const k = dist > max ? max / dist : 1;
        moveKnob(dx * k, dy * k);
        if (dist < 22 * unit) return; // мёртвая зона в центре
        press(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 1 : 3) : dy > 0 ? 2 : 0);
    };
    const padDown = (e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        touchRef.current = e.pointerId;
        stick(e);
    };
    const padMove = (e) => {
        if (touchRef.current === e.pointerId) stick(e);
    };
    const padUp = (e) => {
        if (touchRef.current !== e.pointerId) return;
        touchRef.current = null;
        moveKnob(0, 0);
    };
    const menuButton = () => {
        const p = phaseRef.current;
        if (p === "playing") return go("paused");
        // чтобы случайное касание не стёрло рисунок и не оборвало забег
        if (["preview", "naming", "analyzing", "countdown", "caught"].includes(p)) return;
        sessionRef.current = null;
        go("menu");
    };
    useEffect(() => {
        const map = {
            ArrowUp: 0,
            w: 0,
            W: 0,
            ArrowRight: 1,
            d: 1,
            D: 1,
            ArrowDown: 2,
            s: 2,
            S: 2,
            ArrowLeft: 3,
            a: 3,
            A: 3,
        };
        const onKey = (e) => {
            if (e.key in map) (e.preventDefault(), press(map[e.key]));
            else if (e.key === "Escape" || e.key === "p") togglePause();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [press, togglePause]);

    // ---------- редактор: рисование протяжкой, откат ----------
    const draftRef = useRef(null);
    draftRef.current = draft;
    const histRef = useRef([]);
    const paintRef = useRef(null); // символ, которым красим во время протяжки
    const cellUnder = (e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        return rendRef.current?.cellAt(e.clientX - rect.left, e.clientY - rect.top, gameRef.current);
    };
    const paintAt = (cell, ch) => {
        if (!cell) return;
        setDraft((d) => {
            if (d.cells[cell.r][cell.c] === ch) return d;
            const cells = d.cells.map((r) => r.slice());
            cells[cell.r][cell.c] = ch;
            return { ...d, cells };
        });
    };
    const undo = () => {
        const prev = histRef.current.pop();
        if (prev) setDraft((d) => ({ ...d, cells: prev }));
    };
    const clearAll = () => {
        histRef.current.push(draftRef.current.cells);
        setDraft((d) => ({
            ...d,
            cells: Array.from({ length: 21 }, (_, r) =>
                Array.from({ length: 15 }, (_, c) => (r === 0 || r === 20 || c === 0 || c === 14 ? "W" : "."))
            ),
        }));
    };

    const onRoomDown = (e) => {
        if (phaseRef.current === "preview" && draftRef.current) {
            const cell = cellUnder(e);
            if (!cell) return;
            // первая клетка задаёт действие протяжки: тот же инструмент поверх такого же = стереть
            const ch = draftRef.current.cells[cell.r][cell.c] === toolRef.current ? "." : toolRef.current;
            histRef.current.push(draftRef.current.cells);
            if (histRef.current.length > 50) histRef.current.shift();
            paintRef.current = ch;
            paintAt(cell, ch);
            return;
        }
        swipeRef.current = { x: e.clientX, y: e.clientY };
    };
    const onRoomMove = (e) => {
        if (paintRef.current !== null) return paintAt(cellUnder(e), paintRef.current);
        const s = swipeRef.current;
        if (!s) return;
        const dx = e.clientX - s.x;
        const dy = e.clientY - s.y;
        if (Math.max(Math.abs(dx), Math.abs(dy)) < 16) return;
        press(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 1 : 3) : dy > 0 ? 2 : 0);
        swipeRef.current = { x: e.clientX, y: e.clientY };
    };
    const onRoomUp = () => {
        paintRef.current = null;
        swipeRef.current = null;
    };

    // ---------- архив, детали, рекорды ----------
    const openList = async (tab) => {
        setList({ tab, items: [], loading: true });
        go("list");
        try {
            const r = await api.getMazes({ scope: tab });
            setList({ tab, items: r?.Mazes || [], loading: false });
        } catch {
            setList({ tab, items: [], loading: false, error: true });
        }
    };
    const openBoard = (m, back) => {
        boardBackRef.current = back;
        setBoard(null);
        go("board");
        api.getMazeLeaderboard(m.Id, monster.Id)
            .then(setBoard)
            .catch(() => setBoard({ Rows: [] }));
    };
    const nextMaze = async () => {
        setBusy(true);
        try {
            const r = await api.getMazes({ scope: "community", random: 1, limit: 1, exclude: maze?.Id });
            const m = r?.Mazes?.[0];
            if (!m) return say("NO OTHER MAZES YET");
            await beginSession(m, { test: false });
        } catch {
            say("COULD NOT LOAD A MAZE");
        } finally {
            setBusy(false);
        }
    };
    const publish = async () => {
        setBusy(true);
        try {
            const r = await api.publishMaze(maze.Id);
            setMaze(r?.Maze || { ...maze, Status: "published" });
            say("PUBLISHED");
            go("details");
        } catch {
            say("COULD NOT PUBLISH");
        } finally {
            setBusy(false);
        }
    };

    // ---------- скан и сохранение ----------
    // телефонное фото может быть повёрнуто EXIF'ом и весить 10 МБ: нормализуем в JPEG до 2048 px
    const prepareImage = async (file) => {
        try {
            const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
            const k = Math.min(1, 2048 / Math.max(bmp.width, bmp.height));
            const cv = document.createElement("canvas");
            cv.width = Math.round(bmp.width * k);
            cv.height = Math.round(bmp.height * k);
            cv.getContext("2d").drawImage(bmp, 0, 0, cv.width, cv.height);
            const blob = await new Promise((res) => cv.toBlob(res, "image/jpeg", 0.9));
            return blob || file;
        } catch {
            return file;
        }
    };
    // распознавание: сначала компьютерное зрение на устройстве (точно и без сервера),
    // если лист не найден, запасной вариант: AI на сервере
    const analyze = async (file) => {
        if (!file) return;
        setProg(5);
        go("analyzing");
        const id = setInterval(() => setProg((p) => Math.min(90, p + 6)), 250);
        const finish = (grid, title) => {
            clearInterval(id);
            setDraft((d) => ({ cells: grid.map((x) => [...x]), id: d?.id ?? null, title: d?.title ?? title ?? "" }));
            setProg(100);
            go("preview");
        };
        try {
            let res = null;
            try {
                res = await scanImageFile(file);
            } catch {
                res = null;
            }
            if (res && res.grid?.length === 21) return finish(res.grid);

            const fd = new FormData();
            fd.append("file", await prepareImage(file), "maze.jpg");
            const r = await api.scanMaze(fd);
            const okGrid = Array.isArray(r?.Grid) && r.Grid.length === 21 && r.Grid.every((x) => [...x].length === 15);
            if (r?.Status === "unreadable" || !okGrid) throw new Error("unreadable");
            finish(r.Grid);
        } catch {
            clearInterval(id);
            say("CAN'T READ THE SHEET");
            go("scan");
        }
    };
    // пустая сетка с готовой рамкой: рисовать пальцем без бумаги
    const drawFromScratch = () => {
        const cells = Array.from({ length: 21 }, (_, r) =>
            Array.from({ length: 15 }, (_, c) => (r === 0 || r === 20 || c === 0 || c === 14 ? "W" : "."))
        );
        histRef.current = [];
        setDraft({ cells, id: null, title: "" });
        setTool("W");
        go("preview");
    };
    const save = async () => {
        setBusy(true);
        try {
            const body = { grid: rows, title: draft.title.trim() };
            const r = draft.id ? await api.updateMaze(draft.id, body) : await api.createMaze(body);
            setMaze(r.Maze);
            setDraft(null);
            api.getMazeMe()
                .then(setMe)
                .catch(() => {});
            say("MAZE SAVED");
            go("details");
        } catch {
            say("COULD NOT SAVE");
        } finally {
            setBusy(false);
        }
    };
    const editMaze = () => {
        setDraft({ cells: maze.Grid.map((x) => [...x]), id: maze.Id, title: maze.Title || "" });
        go("preview");
    };

    const u = roomW / 100;
    const uh = (sz.w * LAYOUT.topHole.w) / 100;
    const sess = sessionRef.current;
    const chasers = sess?.chasers || [];
    const isMine = maze?.IsMine;
    const canTest = isMine && maze?.Status !== "published";

    const speedPicker = (
        <>
            <Note u={u}>GAME SPEED</Note>
            <Btns u={u}>
                {SPEEDS.map(([label, v]) => (
                    <Btn key={label} u={u} ghost={speed !== v} onClick={() => pickSpeed(v)}>
                        {label}
                    </Btn>
                ))}
            </Btns>
        </>
    );

    const reportBtns = result && (
        <Btns u={u}>
            {result.ok && result.test && result.mazeStatus === "ready" && (
                <Btn u={u} disabled={busy} onClick={publish}>
                    PUBLISH MAZE
                </Btn>
            )}
            {result.ok && !result.test && (
                <Btn u={u} disabled={busy} onClick={nextMaze}>
                    NEXT MAZE
                </Btn>
            )}
            {!result.ok && result.test && (
                <Btn u={u} ghost onClick={editMaze}>
                    EDIT MAZE
                </Btn>
            )}
            <Btn u={u} ghost disabled={busy} onClick={retry}>
                {result.ok ? "PLAY AGAIN" : "RETRY"}
            </Btn>
            <Btn u={u} ghost onClick={() => openBoard(maze, result.ok ? "cleared" : "failed")}>
                RECORDS
            </Btn>
            <Btn u={u} ghost onClick={() => go("menu")}>
                MENU
            </Btn>
        </Btns>
    );

    return (
        <div
            style={{
                width: "100%",
                height: "100%",
                minWidth: 0,
                minHeight: 0,
                boxSizing: "border-box",
                padding:
                    "env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)",
                userSelect: "none",
                WebkitUserSelect: "none",
                WebkitTouchCallout: "none",
            }}
        >
            <div
                ref={outerRef}
                onPointerDownCapture={() => sfx.unlock()}
                style={{ width: "100%", height: "100%", position: "relative", overflow: "hidden" }}
            >
                <div
                    style={{
                        position: "absolute",
                        left: "50%",
                        top: "50%",
                        transform: "translate(-50%, -50%)",
                        width: sz.w,
                        height: sz.h,
                        fontFamily: MONO,
                    }}
                >
                    {/* HUD */}
                    <div
                        style={{
                            position: "absolute",
                            ...pct(LAYOUT.topHole),
                            background: "radial-gradient(#0f3a28,#06170f)",
                            color: C.green,
                            display: "flex",
                            alignItems: "stretch",
                            padding: `${uh}px`,
                            boxSizing: "border-box",
                            gap: 2 * uh,
                        }}
                    >
                        <div style={{ width: "18%", display: "grid", placeItems: "center" }}>
                            <Sprite asset={assetsRef.current.runner} kind="avatar" size={14 * uh} />
                        </div>
                        <div
                            style={{
                                flex: 1,
                                display: "flex",
                                flexDirection: "column",
                                borderLeft: `1px solid ${C.line}`,
                            }}
                        >
                            <div
                                style={{
                                    display: "flex",
                                    justifyContent: "space-between",
                                    padding: `0 ${2 * uh}px`,
                                    fontSize: 2.6 * uh,
                                    borderBottom: `1px solid ${C.line}`,
                                    height: "30%",
                                    alignItems: "center",
                                }}
                            >
                                <span>
                                    BORF NAME: <b>{name}</b>
                                </span>
                                <span style={{ letterSpacing: 0.4 * uh }}>
                                    {[0, 1, 2].map((i) => (
                                        <span key={i} style={{ opacity: i < lives ? 1 : 0.2 }}>
                                            ♥
                                        </span>
                                    ))}
                                </span>
                            </div>
                            <div style={{ flex: 1, display: "flex" }}>
                                <Stat uh={uh} label="TIME" value={fmt(sec)} />
                                <Stat
                                    uh={uh}
                                    label="GEMS COLLECTED"
                                    value={`♦ ${String(gems).padStart(4, "0")}`}
                                    left
                                />
                            </div>
                        </div>
                    </div>

                    {/* комната */}
                    <div
                        onPointerDown={onRoomDown}
                        onPointerMove={onRoomMove}
                        onPointerUp={onRoomUp}
                        onPointerCancel={onRoomUp}
                        style={{
                            position: "absolute",
                            ...pct(LAYOUT.roomHole),
                            background: "radial-gradient(#0f3a28,#06170f)",
                            overflow: "hidden",
                            touchAction: "none",
                        }}
                    >
                        <canvas
                            ref={canvasRef}
                            style={{
                                width: "100%",
                                height: "100%",
                                display: ready && CANVAS_PHASES.includes(phase) ? "block" : "none",
                            }}
                        />
                        {goFlash && <Big u={u}>GO!</Big>}
                        {phase === "countdown" && <Big u={u}>{count}</Big>}
                        {(phase === "playing" || phase === "paused") && (
                            <>
                                {fx && (
                                    <div
                                        style={{
                                            position: "absolute",
                                            top: 1.5 * u,
                                            left: 2 * u,
                                            fontSize: 3 * u,
                                            fontWeight: 700,
                                            color: C.gold,
                                            textShadow: "0 0 6px #000",
                                        }}
                                    >
                                        {fx}
                                    </div>
                                )}
                                <button
                                    onPointerDown={(e) => e.stopPropagation()}
                                    onPointerUp={(e) => e.stopPropagation()}
                                    onClick={togglePause}
                                    aria-label="pause"
                                    style={{
                                        position: "absolute",
                                        top: 1.2 * u,
                                        right: 1.5 * u,
                                        width: 6.5 * u,
                                        height: 6.5 * u,
                                        borderRadius: "50%",
                                        border: `1px solid ${C.line}`,
                                        background: "rgba(5,18,13,0.7)",
                                        color: C.green,
                                        fontSize: 3 * u,
                                        padding: 0,
                                        fontFamily: MONO,
                                    }}
                                >
                                    II
                                </button>
                            </>
                        )}
                        {!ready && (
                            <Overlay solid>
                                <Title u={u}>SYNCING...</Title>
                            </Overlay>
                        )}

                        {ready && phase === "menu" && (
                            <Overlay solid>
                                <Title u={u}>BORF-MAZE MENU</Title>
                                <Btn u={u} wide onClick={() => go("scan")}>
                                    SCAN MAZE
                                </Btn>
                                <Btn u={u} wide ghost onClick={() => openList("mine")}>
                                    MAZE ARCHIVE
                                </Btn>
                                <Btn u={u} wide ghost onClick={() => openList("community")}>
                                    PLAY
                                </Btn>
                                <Btn u={u} wide ghost onClick={() => go("guide")}>
                                    FIELD GUIDE
                                </Btn>
                                <Btn u={u} wide ghost onClick={onChangeBorf}>
                                    CHANGE BORF
                                </Btn>
                                <Btn u={u} wide ghost onClick={() => go("settings")}>
                                    SETTINGS
                                </Btn>
                                <Btn u={u} wide ghost onClick={onExit}>
                                    EXIT
                                </Btn>
                            </Overlay>
                        )}
                        {phase === "guide" && (
                            <Overlay solid>
                                <Title u={u}>FIELD GUIDE</Title>
                                <Note u={u}>
                                    Print the template at 100% size. Colour wall cells, leave paths white, keep the
                                    outer wall solid. Mark two wormholes with X.
                                </Note>
                                <Btn u={u} wide onClick={() => window.open(FIELD_GUIDE_URL, "_blank")}>
                                    DOWNLOAD GUIDE
                                </Btn>
                                <Btn u={u} wide ghost onClick={() => window.open(TEMPLATE_URL, "_blank")}>
                                    DOWNLOAD TEMPLATE
                                </Btn>
                                <Btn u={u} ghost onClick={() => go("menu")}>
                                    BACK
                                </Btn>
                            </Overlay>
                        )}
                        {phase === "settings" && (
                            <Overlay solid>
                                <Title u={u}>SETTINGS</Title>
                                {speedPicker}
                                <Btn
                                    u={u}
                                    wide
                                    ghost
                                    disabled={!sfx.connected}
                                    onClick={() => (sfx.setMuted(!muted), setMuted(!muted))}
                                >
                                    SOUND: {sfx.connected ? (muted ? "OFF" : "ON") : "N/A"}
                                </Btn>
                                <Btn
                                    u={u}
                                    wide
                                    ghost
                                    onClick={() => (lsSet("maze:reduced", reduced ? "0" : "1"), setReduced(!reduced))}
                                >
                                    REDUCED EFFECTS: {reduced ? "ON" : "OFF"}
                                </Btn>
                                <Btn u={u} ghost onClick={() => go("menu")}>
                                    BACK
                                </Btn>
                            </Overlay>
                        )}
                        {phase === "scan" && (
                            <Overlay solid>
                                <Title u={u}>SCAN MAZE</Title>
                                <Note u={u}>
                                    1. Print the template and colour the wall cells with a marker.
                                    <br />
                                    2. Photograph the whole grid with its A-O and 01-21 labels, TEST MAZE at the top.
                                    <br />
                                    3. Keep it flat and well lit.
                                </Note>
                                <input
                                    ref={fileRef}
                                    type="file"
                                    accept="image/*"
                                    capture="environment"
                                    hidden
                                    onChange={(e) => (analyze(e.target.files?.[0]), (e.target.value = ""))}
                                />
                                <Btn u={u} wide onClick={() => fileRef.current?.click()}>
                                    TAKE OR CHOOSE PHOTO
                                </Btn>
                                <Btn u={u} wide ghost onClick={drawFromScratch}>
                                    DRAW ON SCREEN
                                </Btn>
                                <Btn u={u} wide ghost onClick={() => window.open(TEMPLATE_URL, "_blank")}>
                                    GET TEMPLATE
                                </Btn>
                                <Btn u={u} ghost onClick={() => go("menu")}>
                                    BACK
                                </Btn>
                            </Overlay>
                        )}
                        {phase === "analyzing" && (
                            <Overlay solid>
                                <Title u={u}>MAZE ANALYSIS</Title>
                                <div
                                    style={{
                                        width: "70%",
                                        height: 1.6 * u,
                                        border: `1px solid ${C.green}`,
                                        borderRadius: u,
                                    }}
                                >
                                    <div
                                        style={{
                                            width: `${prog}%`,
                                            height: "100%",
                                            background: C.green,
                                            borderRadius: u,
                                            transition: "width .6s",
                                        }}
                                    />
                                </div>
                                <Note u={u}>{prog}% · Following lines...</Note>
                            </Overlay>
                        )}
                        {phase === "preview" && draft && check && (
                            <Overlay bottom="30%">
                                {check.errors.slice(0, 2).map((e) => (
                                    <Note key={e} u={u} color={C.red}>
                                        {e}
                                    </Note>
                                ))}
                                {check.warnings.slice(0, 1).map((e) => (
                                    <Note key={e} u={u} color={C.gold}>
                                        {e}
                                    </Note>
                                ))}
                                {check.ok && !check.warnings.length && (
                                    <Note u={u}>Looks good. Pick a tool, tap or drag over cells.</Note>
                                )}
                                <Btns u={u}>
                                    {[
                                        ["W", "WALL"],
                                        [".", "ERASE"],
                                        ["X", "X"],
                                        ["▢", "□"],
                                        ["◯", "O"],
                                    ].map(([t, label]) => (
                                        <Btn key={t} u={u} ghost={tool !== t} onClick={() => setTool(t)}>
                                            {label}
                                        </Btn>
                                    ))}
                                </Btns>
                                <Btns u={u}>
                                    <Btn u={u} ghost onClick={undo}>
                                        UNDO
                                    </Btn>
                                    <Btn u={u} ghost onClick={clearAll}>
                                        CLEAR
                                    </Btn>
                                    <Btn u={u} ghost onClick={() => go("scan")}>
                                        RESCAN
                                    </Btn>
                                    {draft.id && (
                                        <Btn u={u} ghost onClick={() => (setDraft(null), go("details"))}>
                                            CANCEL
                                        </Btn>
                                    )}
                                    <Btn u={u} disabled={!check.ok} onClick={() => go("naming")}>
                                        SAVE
                                    </Btn>
                                </Btns>
                            </Overlay>
                        )}
                        {phase === "naming" && draft && (
                            <Overlay solid>
                                <Title u={u}>NAME YOUR MAZE</Title>
                                <input
                                    value={draft.title}
                                    maxLength={24}
                                    placeholder="Optional title"
                                    onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                                    style={{
                                        width: "80%",
                                        fontFamily: MONO,
                                        fontSize: 3.6 * u,
                                        padding: 1.6 * u,
                                        background: "transparent",
                                        color: C.green,
                                        border: `1px solid ${C.line}`,
                                        borderRadius: u,
                                        boxSizing: "border-box",
                                    }}
                                />
                                <Note u={u}>It is saved as private and untested. Pass a test run to publish it.</Note>
                                <Btns u={u}>
                                    <Btn u={u} ghost onClick={() => go("preview")}>
                                        BACK
                                    </Btn>
                                    <Btn u={u} disabled={busy} onClick={save}>
                                        {busy ? "SAVING..." : "SAVE"}
                                    </Btn>
                                </Btns>
                            </Overlay>
                        )}

                        {phase === "list" && (
                            <Overlay solid>
                                <Btns u={u}>
                                    <Btn u={u} ghost={list.tab !== "mine"} onClick={() => openList("mine")}>
                                        MY MAZES
                                    </Btn>
                                    <Btn u={u} ghost={list.tab !== "community"} onClick={() => openList("community")}>
                                        COMMUNITY
                                    </Btn>
                                </Btns>
                                {list.loading && <Note u={u}>Loading...</Note>}
                                {list.error && (
                                    <Note u={u} color={C.red}>
                                        Couldn't load mazes.
                                    </Note>
                                )}
                                {!list.loading && !list.error && !list.items.length && (
                                    <Note u={u}>
                                        {list.tab === "mine"
                                            ? "No mazes yet. Scan your first drawing."
                                            : "No published mazes yet."}
                                    </Note>
                                )}
                                {list.items.map((m) => (
                                    <MazeCard key={m.Id} u={u} m={m} onClick={() => (setMaze(m), go("details"))} />
                                ))}
                                <Btns u={u}>
                                    <Btn u={u} ghost onClick={() => go("stats")}>
                                        STATS
                                    </Btn>
                                    <Btn u={u} ghost onClick={() => go("menu")}>
                                        BACK
                                    </Btn>
                                </Btns>
                            </Overlay>
                        )}
                        {phase === "stats" && (
                            <Overlay solid>
                                <Title u={u}>STATS</Title>
                                <Box u={u}>
                                    <Row u={u} k="Mazes created:" v={me?.Created ?? "-"} />
                                    <Row u={u} k="Mazes published:" v={me?.Published ?? "-"} />
                                    <Row u={u} k="Layouts cleared:" v={me?.LayoutsCleared ?? "-"} />
                                    <Row u={u} k="Gems collected:" v={me?.Gems ?? "-"} />
                                    <Row u={u} k="Freeze (□):" v={me?.Unlocks?.Freeze ? "unlocked" : "at 6 mazes"} />
                                    <Row
                                        u={u}
                                        k="Double speed (O):"
                                        v={me?.Unlocks?.Boost ? "unlocked" : "at 3 mazes"}
                                    />
                                </Box>
                                <Btn u={u} ghost onClick={() => go("list")}>
                                    BACK
                                </Btn>
                            </Overlay>
                        )}
                        {phase === "details" && maze && (
                            <Overlay solid>
                                <Title u={u}>{maze.Title || maze.Reference}</Title>
                                <Box u={u}>
                                    <Row u={u} k="Reference:" v={maze.Reference} />
                                    <Row
                                        u={u}
                                        k="Creator:"
                                        v={`${maze.CreatorName || "-"} ${maze.CreatorBorfologistId || ""}`}
                                    />
                                    <Row u={u} k="Created:" v={fmtDate(maze.Created)} />
                                    {isMine && <Row u={u} k="Status:" v={statusLabel(maze.Status)} color={C.gold} />}
                                    <Row u={u} k="Difficulty:" v={diffLabel(maze.Difficulty)} />
                                    <Row u={u} k="Plays:" v={maze.Plays ?? 0} />
                                    <Row u={u} k="Different BORFs:" v={maze.Players ?? 0} />
                                    <Row
                                        u={u}
                                        k="Typical time:"
                                        v={maze.TypicalSeconds ? fmt(maze.TypicalSeconds) : "-"}
                                    />
                                    <Row
                                        u={u}
                                        k="Fastest:"
                                        v={maze.Best ? `${fmt(maze.Best.Seconds)} ${maze.Best.Name || ""}` : "-"}
                                    />
                                    <Row u={u} k="Your best:" v={maze.MyBest ? fmt(maze.MyBest) : "-"} />
                                </Box>
                                <Btns u={u}>
                                    <Btn u={u} disabled={busy} onClick={() => beginSession(maze, { test: canTest })}>
                                        {busy ? "LOADING..." : canTest ? "TEST RUN" : "PLAY"}
                                    </Btn>
                                    <Btn u={u} ghost onClick={() => openBoard(maze, "details")}>
                                        RECORDS
                                    </Btn>
                                    {canTest && (
                                        <Btn u={u} ghost onClick={editMaze}>
                                            EDIT
                                        </Btn>
                                    )}
                                    {isMine && maze.Status === "ready" && (
                                        <Btn u={u} ghost disabled={busy} onClick={publish}>
                                            PUBLISH
                                        </Btn>
                                    )}
                                    <Btn u={u} ghost onClick={() => openList(list.tab)}>
                                        BACK
                                    </Btn>
                                </Btns>
                            </Overlay>
                        )}
                        {phase === "board" && (
                            <Overlay solid>
                                <Title u={u}>FASTEST RUNNERS</Title>
                                <Board u={u} data={board} />
                                <Btn u={u} ghost onClick={() => go(boardBackRef.current)}>
                                    BACK
                                </Btn>
                            </Overlay>
                        )}

                        {phase === "intro" && sess && (
                            <Overlay>
                                <Note u={u}>
                                    {sess.maze.Title || sess.maze.Reference} · {sess.maze.CreatorName || "-"} ·{" "}
                                    {diffLabel(sess.maze.Difficulty)}
                                    {sess.test ? " · TEST" : ""}
                                </Note>
                                <Box u={u} title="YOUR RUNNER">
                                    <Sprite asset={assetsRef.current.runner} kind="avatar" size={16 * u} />
                                    <div style={{ fontSize: 3 * u, color: C.dim }}>{name}</div>
                                </Box>
                                <Box u={u} title="CHASERS">
                                    <div style={{ display: "flex", justifyContent: "space-around", width: "100%" }}>
                                        {chasers.map((c, i) => (
                                            <div key={i} style={{ textAlign: "center", minWidth: 0 }}>
                                                <Sprite
                                                    asset={assetsRef.current.chasers[i]}
                                                    kind="avatar"
                                                    size={14 * u}
                                                />
                                                <div style={{ fontSize: 2.8 * u, color: C.dim }}>{c.Name}</div>
                                                <div style={{ fontSize: 1.8 * u, color: C.line }}>
                                                    {c.BorfologistId}
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                </Box>
                                <Btns u={u}>
                                    <Btn u={u} ghost onClick={() => go("details")}>
                                        BACK
                                    </Btn>
                                    <Btn u={u} onClick={startRun}>
                                        START
                                    </Btn>
                                </Btns>
                            </Overlay>
                        )}
                        {phase === "paused" && (
                            <Overlay>
                                <Title u={u}>PAUSED</Title>
                                <Btn u={u} wide onClick={togglePause}>
                                    RESUME
                                </Btn>
                                <Btn u={u} wide ghost onClick={() => ((sessionRef.current = null), go("menu"))}>
                                    QUIT RUN
                                </Btn>
                            </Overlay>
                        )}
                        {phase === "caught" && (
                            <Overlay>
                                <Box u={u} title="RUNNER CAUGHT BY:">
                                    <div style={{ display: "flex", gap: 6 * u, alignItems: "center" }}>
                                        <Sprite asset={assetsRef.current.runner} kind="hit" size={20 * u} />
                                        <Sprite asset={assetsRef.current.chasers[caughtBy]} kind="idle" size={20 * u} />
                                    </div>
                                    <div style={{ fontSize: 2.8 * u, color: C.dim }}>
                                        {name} · {chasers[caughtBy]?.Name}
                                    </div>
                                </Box>
                                <div style={{ fontSize: 3.4 * u }}>LIVES LEFT: {"♥".repeat(lives)}</div>
                                <div style={{ fontSize: 3.8 * u, fontWeight: 700 }}>GET READY...</div>
                            </Overlay>
                        )}
                        {(phase === "cleared" || phase === "failed") && result && (
                            <Overlay>
                                <Report u={u} r={result} name={name} />
                                {reportBtns}
                            </Overlay>
                        )}
                        {toast && (
                            <div
                                style={{
                                    position: "absolute",
                                    bottom: 3 * u,
                                    left: 0,
                                    right: 0,
                                    textAlign: "center",
                                    fontSize: 3 * u,
                                    color: C.gold,
                                    zIndex: 4,
                                }}
                            >
                                {toast}
                            </div>
                        )}
                    </div>

                    <img
                        src={frameImg}
                        alt=""
                        draggable={false}
                        style={{
                            position: "absolute",
                            inset: 0,
                            width: "100%",
                            height: "100%",
                            pointerEvents: "none",
                            zIndex: 3,
                        }}
                    />
                    <div
                        onPointerDown={padDown}
                        onPointerMove={padMove}
                        onPointerUp={padUp}
                        onPointerCancel={padUp}
                        style={{ position: "absolute", ...pct(LAYOUT.pad), zIndex: 5, touchAction: "none" }}
                    >
                        <img
                            ref={knobRef}
                            src={knobImg}
                            alt=""
                            draggable={false}
                            style={{
                                position: "absolute",
                                left: "36.03%",
                                top: "29.32%",
                                width: "28.43%",
                                pointerEvents: "none",
                            }}
                        />
                    </div>
                    {/*
                    <div
                        onPointerDown={togglePause}
                        style={{ position: "absolute", ...pct(LAYOUT.pause), zIndex: 5, touchAction: "none" }}
                    />
                    <div
                        onPointerDown={menuButton}
                        style={{ position: "absolute", ...pct(LAYOUT.menu), zIndex: 5, touchAction: "none" }}
                    />
                    */}
                </div>
            </div>
        </div>
    );
}
