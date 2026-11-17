import AdminHeader from "@components/AdminHeader";
import MonsterPicker from "@components/MonsterPicker";
import { useEffect, useMemo, useState } from "react";
import { useOutletContext } from "react-router-dom";
import api from "../../api";
import { playPath } from "../../routes";

const GAME_ID = "dodge";

// Поля формы. Ключ вида "travel.0" — элемент массива в конфиге.
const GROUPS = [
    {
        title: "Start",
        fields: [
            { key: "startDelay", label: "Start delay", unit: "s", help: "Pause before the first orb." },
            { key: "rampSeconds", label: "Ramp length", unit: "s", help: "Time until difficulty reaches its maximum." },
        ],
    },
    {
        title: "Orb flight time",
        fields: [
            { key: "travel.0", label: "At start", unit: "s", help: "Spawn → player. Higher is easier." },
            { key: "travel.1", label: "At max difficulty", unit: "s", help: "Must be ≤ the start value." },
        ],
    },
    {
        title: "Spawn interval",
        fields: [
            { key: "interval.0", label: "At start", unit: "s" },
            { key: "interval.1", label: "At max difficulty", unit: "s", help: "Must be ≤ the start value." },
            { key: "minInterval", label: "Hard minimum", unit: "s", help: "Never spawn faster than this." },
            { key: "jitter", label: "Jitter", help: "Random ± share of the interval, 0–0.5." },
        ],
    },
    {
        title: "Pairs",
        fields: [
            { key: "pairStart", label: "Pairs start at difficulty", help: "0 ≤ x < 1." },
            { key: "pairMaxChance", label: "Max pair chance", help: "0–1, reached at max difficulty." },
        ],
    },
    {
        title: "Fairness",
        fields: [
            { key: "safeWindow", label: "Safe window", unit: "s", help: "Orbs never close all 3 lanes within this window." },
            { key: "hitGrace", label: "Hit grace", unit: "s", help: "Extra time to dodge after an orb arrives." },
        ],
    },
    {
        title: "Feel",
        fields: [
            { key: "moveEase", label: "Move easing", help: "Higher = snappier lane change (visual only)." },
            { key: "dyingSeconds", label: "Death animation", unit: "s" },
            { key: "maxDt", label: "Max frame step", unit: "s", help: "Frame-time clamp against lag spikes." },
        ],
    },
];
const KEYS = GROUPS.flatMap((g) => g.fields.map((f) => f.key));

const getField = (cfg, key) => {
    const [k, i] = key.split(".");
    return i === undefined ? cfg[k] : cfg[k][i];
};
const toForm = (cfg) => Object.fromEntries(KEYS.map((k) => [k, String(getField(cfg, k))]));

function fromForm(form) {
    const n = (k) => (form[k].trim() === "" ? NaN : Number(form[k]));
    const cfg = {
        startDelay: n("startDelay"),
        rampSeconds: n("rampSeconds"),
        travel: [n("travel.0"), n("travel.1")],
        interval: [n("interval.0"), n("interval.1")],
        minInterval: n("minInterval"),
        jitter: n("jitter"),
        pairStart: n("pairStart"),
        pairMaxChance: n("pairMaxChance"),
        safeWindow: n("safeWindow"),
        hitGrace: n("hitGrace"),
        moveEase: n("moveEase"),
        dyingSeconds: n("dyingSeconds"),
        maxDt: n("maxDt"),
    };
    const flat = [...Object.values(cfg).flat()];
    return flat.every(Number.isFinite) ? cfg : null;
}

// Зеркало DodgeConfig.Validate на сервере: быстрый отклик. Решает всё равно сервер.
function validate(c) {
    const pos = (name, v, max) => (v > 0 && v <= max ? null : `${name} must be > 0 and ≤ ${max}`);
    return (
        pos("startDelay", c.startDelay, 10) ||
        pos("rampSeconds", c.rampSeconds, 600) ||
        pos("travel start", c.travel[0], 10) ||
        pos("travel max", c.travel[1], 10) ||
        (c.travel[0] < c.travel[1] ? "travel at start must be ≥ travel at max difficulty" : null) ||
        pos("interval start", c.interval[0], 10) ||
        pos("interval max", c.interval[1], 10) ||
        (c.interval[0] < c.interval[1] ? "interval at start must be ≥ interval at max difficulty" : null) ||
        pos("minInterval", c.minInterval, 10) ||
        (c.minInterval > c.interval[1] ? "minInterval must be ≤ interval at max difficulty" : null) ||
        (c.jitter < 0 || c.jitter > 0.5 ? "jitter must be between 0 and 0.5" : null) ||
        (c.pairStart < 0 || c.pairStart >= 1 ? "pairStart must be in [0, 1)" : null) ||
        (c.pairMaxChance < 0 || c.pairMaxChance > 1 ? "pairMaxChance must be in [0, 1]" : null) ||
        pos("safeWindow", c.safeWindow, 10) ||
        (c.hitGrace < 0 || c.hitGrace > 1 ? "hitGrace must be between 0 and 1" : null) ||
        pos("moveEase", c.moveEase, 100) ||
        pos("dyingSeconds", c.dyingSeconds, 10) ||
        pos("maxDt", c.maxDt, 0.1)
    );
}

const lerp = (a, b, t) => a + (b - a) * t;

// Как параметры ведут себя по ходу забега — главное, на что смотрят при балансировке.
function curve(c) {
    const times = [...new Set([0, 15, 30, 60, c.rampSeconds].map((t) => Math.round(t)))].sort((a, b) => a - b);
    return times.map((t) => {
        const x = Math.min(1, t / c.rampSeconds);
        const d = 1 - (1 - x) * (1 - x);
        const interval = Math.max(c.minInterval, lerp(c.interval[0], c.interval[1], d));
        const pair = Math.max(0, d - c.pairStart) * (c.pairMaxChance / (1 - c.pairStart));
        return { t, d, travel: lerp(c.travel[0], c.travel[1], d), interval, pair, rate: (1 + pair) / interval };
    });
}

const inputCls =
    "w-24 bg-gray-950 text-xs text-gray-200 border border-gray-800 focus:border-blue-500 rounded px-2 py-1 outline-none font-mono text-right disabled:opacity-60";
const btn = "text-xs px-3 py-1.5 rounded font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed";

export default function AdminBalance() {
    const { isAdmin } = useOutletContext();

    const [saved, setSaved] = useState(null);
    const [defaults, setDefaults] = useState(null);
    const [form, setForm] = useState(null);
    const [loadError, setLoadError] = useState(null);
    const [saving, setSaving] = useState(false);
    const [message, setMessage] = useState(null); // { ok, text }

    useEffect(() => {
        let off = false;
        api.getGameConfig(GAME_ID)
            .then((r) => {
                if (off) return;
                setSaved(r.Config);
                setDefaults(r.Defaults ?? null);
                setForm(toForm(r.Config));
            })
            .catch((e) => !off && setLoadError(e.message));
        return () => {
            off = true;
        };
    }, []);

    const parsed = useMemo(() => (form ? fromForm(form) : null), [form]);
    const clientError = form ? (parsed ? validate(parsed) : "Every field must be a number") : null;
    const dirty = useMemo(
        () => !!form && !!saved && KEYS.some((k) => form[k] !== String(getField(saved, k))),
        [form, saved]
    );

    async function save() {
        if (!parsed || clientError || saving) return;
        setSaving(true);
        setMessage(null);
        try {
            const r = await api.saveGameConfig(GAME_ID, parsed);
            setSaved(r.Config);
            setForm(toForm(r.Config));
            setMessage({ ok: true, text: "Saved. New game sessions use this config right away." });
        } catch (e) {
            setMessage({ ok: false, text: e.message });
        } finally {
            setSaving(false);
        }
    }

    return (
        <div className="flex-1 min-h-0 flex flex-col bg-gray-950 text-gray-100">
            <AdminHeader />
            <div className="flex-1 min-h-0 overflow-y-auto">
                <div className="max-w-5xl mx-auto p-4 grid gap-4 lg:grid-cols-[1fr_320px] items-start">
                    {/* ── конфиг ── */}
                    <section className="flex flex-col gap-3 min-w-0">
                        <div className="flex items-center justify-between gap-3">
                            <h2 className="text-sm font-bold text-gray-300">Dodge balance</h2>
                            {!isAdmin && <span className="text-[11px] text-gray-500">view only</span>}
                        </div>

                        {loadError && <p className="text-xs text-red-400">Couldn't load config: {loadError}</p>}
                        {!form && !loadError && <p className="text-xs text-gray-500">loading...</p>}

                        {form && (
                            <>
                                <div className="grid gap-3 sm:grid-cols-2">
                                    {GROUPS.map((g) => (
                                        <div key={g.title} className="bg-gray-900 border border-gray-800 rounded-lg p-3">
                                            <div className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mb-2">
                                                {g.title}
                                            </div>
                                            <div className="flex flex-col gap-2.5">
                                                {g.fields.map((f) => (
                                                    <label key={f.key} className="flex items-start justify-between gap-3">
                                                        <span className="min-w-0">
                                                            <span className="block text-xs text-gray-300">{f.label}</span>
                                                            {f.help && (
                                                                <span className="block text-[10px] text-gray-600 leading-tight">
                                                                    {f.help}
                                                                </span>
                                                            )}
                                                        </span>
                                                        <span className="flex items-center gap-1 shrink-0">
                                                            <input
                                                                type="text"
                                                                inputMode="decimal"
                                                                value={form[f.key]}
                                                                disabled={!isAdmin}
                                                                onChange={(e) =>
                                                                    setForm((p) => ({ ...p, [f.key]: e.target.value }))
                                                                }
                                                                className={inputCls}
                                                            />
                                                            <span className="w-3 text-[10px] text-gray-600">{f.unit}</span>
                                                        </span>
                                                    </label>
                                                ))}
                                            </div>
                                        </div>
                                    ))}
                                </div>

                                {isAdmin && (
                                    <div className="flex flex-wrap items-center gap-2">
                                        <button
                                            onClick={save}
                                            disabled={!dirty || !!clientError || saving}
                                            className={`${btn} bg-blue-700 hover:bg-blue-600 text-white`}
                                        >
                                            {saving ? "Saving…" : "Save changes"}
                                        </button>
                                        <button
                                            onClick={() => setForm(toForm(saved))}
                                            disabled={!dirty || saving}
                                            className={`${btn} bg-gray-800 hover:bg-gray-700 text-gray-300`}
                                        >
                                            Revert
                                        </button>
                                        {defaults && (
                                            <button
                                                onClick={() => setForm(toForm(defaults))}
                                                disabled={saving}
                                                className={`${btn} bg-gray-800 hover:bg-gray-700 text-gray-300`}
                                            >
                                                Load defaults
                                            </button>
                                        )}
                                        {dirty && clientError && <span className="text-xs text-amber-400">{clientError}</span>}
                                        {message && (
                                            <span className={`text-xs ${message.ok ? "text-emerald-400" : "text-red-400"}`}>
                                                {message.text}
                                            </span>
                                        )}
                                    </div>
                                )}

                                {parsed && !clientError && (
                                    <div className="bg-gray-900 border border-gray-800 rounded-lg p-3 overflow-x-auto">
                                        <div className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mb-2">
                                            Difficulty curve{dirty ? " (unsaved values)" : ""}
                                        </div>
                                        <table className="w-full text-xs font-mono text-gray-300">
                                            <thead className="text-[10px] text-gray-600">
                                                <tr>
                                                    {["time", "difficulty", "flight", "interval", "pairs", "orbs/s"].map((h) => (
                                                        <th key={h} className="text-right font-normal pb-1 pr-3 last:pr-0">
                                                            {h}
                                                        </th>
                                                    ))}
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {curve(parsed).map((r) => (
                                                    <tr key={r.t} className="text-right">
                                                        <td className="pr-3">{r.t}s</td>
                                                        <td className="pr-3">{r.d.toFixed(2)}</td>
                                                        <td className="pr-3">{r.travel.toFixed(2)}s</td>
                                                        <td className="pr-3">{r.interval.toFixed(2)}s</td>
                                                        <td className="pr-3">{Math.round(r.pair * 100)}%</td>
                                                        <td>{r.rate.toFixed(2)}</td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                )}
                            </>
                        )}
                    </section>

                    {/* ── быстрый запуск ── */}
                    <DemoPanel isAdmin={isAdmin} />
                </div>
            </div>
        </div>
    );
}

function DemoPanel({ isAdmin }) {
    const [state, setState] = useState({ status: "loading", monster: null });
    const [picking, setPicking] = useState(false);
    const [idInput, setIdInput] = useState("");
    const [error, setError] = useState(null);

    useEffect(() => {
        let off = false;
        api.getDemoMonster()
            .then((r) => !off && setState({ status: "ok", monster: r?.Monster ?? null }))
            .catch(() => !off && setState({ status: "error", monster: null }));
        return () => {
            off = true;
        };
    }, []);

    async function setDemo(id) {
        setError(null);
        try {
            const r = await api.setDemoMonster(id);
            setState({ status: "ok", monster: r?.Monster ?? null });
            setIdInput("");
        } catch (e) {
            setError(e.message);
        }
    }

    async function clearDemo() {
        setError(null);
        try {
            await api.clearDemoMonster();
            setState({ status: "ok", monster: null });
        } catch (e) {
            setError(e.message);
        }
    }

    const m = state.monster;

    return (
        <aside className="bg-gray-900 border border-gray-800 rounded-lg p-3 flex flex-col gap-3">
            <div className="text-[11px] font-bold text-gray-400 uppercase tracking-wider">Quick launch</div>

            {state.status === "loading" && <p className="text-xs text-gray-500">loading...</p>}
            {state.status === "error" && <p className="text-xs text-red-400">Couldn't load the demo monster.</p>}

            {state.status === "ok" && m && (
                <div className="flex items-center gap-3">
                    <img
                        src={m.ThumbUrl || m.ImageUrl}
                        alt=""
                        draggable={false}
                        className="w-16 h-16 object-contain rounded bg-gray-950 border border-gray-800"
                    />
                    <div className="min-w-0">
                        <div className="text-sm text-gray-200 truncate">{m.Name}</div>
                        <div className="text-[10px] text-gray-600 font-mono">id {m.Id}</div>
                    </div>
                </div>
            )}

            {state.status === "ok" && m && (
                <a
                    href={playPath(GAME_ID, m.Id)}
                    target="_blank"
                    rel="noreferrer"
                    className={`${btn} text-center bg-emerald-700 hover:bg-emerald-600 text-white`}
                >
                    Play Dodge ↗
                </a>
            )}

            {state.status === "ok" && !m && (
                <p className="text-xs text-gray-500">
                    {isAdmin
                        ? "No demo monster yet. Pick one: staff can play it without owning it."
                        : "No demo monster yet. Ask an admin to set one."}
                </p>
            )}

            <p className="text-[10px] text-gray-600 leading-tight">
                Opens in a new tab. Runs are saved to the leaderboard like any other.
            </p>

            {isAdmin && state.status !== "loading" && (
                <div className="flex flex-col gap-2 border-t border-gray-800 pt-3">
                    <button
                        onClick={() => setPicking(true)}
                        className={`${btn} bg-gray-800 hover:bg-gray-700 text-gray-300`}
                    >
                        {m ? "Change demo monster" : "Pick demo monster"}
                    </button>
                    <div className="flex gap-2">
                        <input
                            type="text"
                            inputMode="numeric"
                            value={idInput}
                            onChange={(e) => setIdInput(e.target.value.replace(/\D/g, ""))}
                            placeholder="or monster id"
                            className="flex-1 min-w-0 bg-gray-950 text-xs text-gray-200 border border-gray-800 focus:border-blue-500 rounded px-2 py-1 outline-none font-mono"
                        />
                        <button
                            onClick={() => setDemo(Number(idInput))}
                            disabled={!idInput}
                            className={`${btn} bg-gray-800 hover:bg-gray-700 text-gray-300`}
                        >
                            Set
                        </button>
                    </div>
                    {m && (
                        <button onClick={clearDemo} className="text-[11px] text-gray-500 hover:text-red-400 text-left">
                            Remove demo monster
                        </button>
                    )}
                    {error && <p className="text-xs text-red-400">{error}</p>}
                </div>
            )}

            {picking && (
                <MonsterPicker
                    title="Demo monster"
                    onClose={() => setPicking(false)}
                    onPick={(mm) => {
                        setPicking(false);
                        setDemo(mm.Id);
                    }}
                />
            )}
        </aside>
    );
}
