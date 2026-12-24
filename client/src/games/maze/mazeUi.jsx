// Мелкие UI-кирпичики и экраны-списки для Maze.jsx
import { spriteFrames } from "./mazeSprites";

export const MONO = "'Space Mono', ui-monospace, Menlo, monospace";
export const C = { panel: "rgba(5,26,18,0.94)", line: "#2f8f66", green: "#4df0a8", dim: "#2aa77a", red: "#ff6b5a", gold: "#ffd84a" };

export const fmt = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
export const fmtShort = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
export const fmtDate = (d) => (d ? new Date(d).toLocaleDateString() : "-");

export function Sprite({ asset, kind = "avatar", size }) {
    const img = asset?.[kind] || asset?.avatar;
    if (!img)
        return (
            <div style={{ width: size, height: size, borderRadius: "50%", background: asset?.color || C.line, display: "grid", placeItems: "center", color: "#04130d", fontWeight: 700, fontSize: size * 0.5 }}>
                {asset?.letter || "?"}
            </div>
        );
    const n = spriteFrames(img);
    return (
        <div
            style={{
                width: size, height: size, backgroundImage: `url(${img.src})`, backgroundRepeat: "no-repeat", imageRendering: "pixelated",
                backgroundSize: n > 1 ? `${n * 100}% 100%` : "contain", backgroundPosition: n > 1 ? "0 0" : "center",
            }}
        />
    );
}

export const Stat = ({ uh, label, value, left }) => (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", borderLeft: left ? `1px solid ${C.line}` : "none" }}>
        <div style={{ fontSize: 2.3 * uh }}>{label}</div>
        <div style={{ fontSize: 6.4 * uh, fontWeight: 700 }}>{value}</div>
    </div>
);

export const Overlay = ({ children, solid, bottom }) => (
    <div
        onPointerDown={(e) => e.stopPropagation()}
        onPointerUp={(e) => e.stopPropagation()}
        style={{
            position: "absolute", left: 0, right: 0, ...(bottom ? { bottom: 0, height: bottom } : { top: 0, bottom: 0 }),
            display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "1.8%",
            background: solid ? "radial-gradient(#0f3a28,#06170f)" : "rgba(2,14,9,0.9)", color: C.green, padding: "3.5%", boxSizing: "border-box", overflowY: "auto",
        }}
    >
        {children}
    </div>
);
export const Big = ({ u, children }) => (
    <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", fontSize: 24 * u, fontWeight: 700, color: C.gold, textShadow: "0 0 12px #000", pointerEvents: "none" }}>{children}</div>
);
export const Title = ({ u, children, color }) => <div style={{ fontSize: 4.4 * u, fontWeight: 700, letterSpacing: 0.3 * u, color, textAlign: "center" }}>{children}</div>;
export const Note = ({ u, children, color = C.dim }) => <div style={{ fontSize: 2.8 * u, color, textAlign: "center", lineHeight: 1.4 }}>{children}</div>;
export const Box = ({ u, title, children }) => (
    <div style={{ width: "92%", border: `1px solid ${C.line}`, borderRadius: 1.2 * u, padding: 2 * u, display: "flex", flexDirection: "column", alignItems: "center", gap: 1.5 * u, boxSizing: "border-box" }}>
        {title && <div style={{ fontSize: 3.4 * u, fontWeight: 700 }}>-{title}-</div>}
        {children}
    </div>
);
export function Btn({ u, onClick, children, ghost, wide, disabled }) {
    return (
        <button
            onClick={onClick}
            disabled={disabled}
            style={{
                fontFamily: MONO, fontSize: 3.2 * u, fontWeight: 700, padding: `${1.6 * u}px ${4 * u}px`, minWidth: wide ? "70%" : undefined, borderRadius: 1 * u,
                border: `1px solid ${C.line}`, background: ghost ? "transparent" : C.line, color: ghost ? C.green : "#04130d", opacity: disabled ? 0.4 : 1,
            }}
        >
            {children}
        </button>
    );
}
export const Row = ({ u, k, v, color }) => (
    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 3 * u, color }}>
        <span>{k}</span>
        <span>{v}</span>
    </div>
);
export const Btns = ({ u, children }) => <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 1.6 * u }}>{children}</div>;

export function Report({ u, r, name }) {
    return (
        <div style={{ width: "92%", display: "flex", flexDirection: "column", gap: 0.9 * u }}>
            <Title u={u} color={r.ok ? C.green : C.red}>{r.ok ? "MAZE CLEARED" : "TEST FAILED"}</Title>
            <Row u={u} k="BORF NAME:" v={name} />
            <Row u={u} k="Mazes completed:" v={String(r.mazesCompleted ?? 0).padStart(3, "0")} />
            <Row u={u} k="Gems collected:" v={`${r.gems}/${r.total}`} />
            <Row u={u} k="Run time:" v={fmt(r.secs)} />
            <Row u={u} k="Lives lost:" v={3 - r.lives} />
            <Row u={u} k="Score:" v={r.score} />
            {r.ok && <Row u={u} k="Personal best:" v={r.best ? fmt(r.best) : "-"} />}
            {r.ok && !!r.behind && <Row u={u} k="Time behind best:" v={fmt(r.behind)} />}
            {r.ok && r.record && <Row u={u} k="Maze record:" v="NEW!" color={C.gold} />}
            {r.ok && r.rank && <Row u={u} k="Your rank:" v={`#${r.rank}/${r.total_players}`} />}
            {r.loading && <Note u={u}>Saving...</Note>}
            {r.unsaved && <Note u={u} color={C.red}>Result not saved.</Note>}
        </div>
    );
}

export function Board({ u, data }) {
    if (!data) return <Note u={u}>Loading...</Note>;
    let prev = 0;
    return (
        <div style={{ width: "94%", display: "flex", flexDirection: "column", gap: 0.8 * u }}>
            <div style={{ display: "flex", justifyContent: "center", gap: 4 * u, fontSize: 2.8 * u, border: `1px solid ${C.line}`, padding: u }}>
                <span>COMPLETED: {data.Completed ?? 0}</span>
                <span>BORFS: {data.Borfs ?? 0}</span>
            </div>
            {!data.Rows?.length && <Note u={u}>No runs yet. Be the first.</Note>}
            {data.Rows?.map((row) => {
                const gap = prev && row.Rank - prev > 1;
                prev = row.Rank;
                return (
                    <div key={row.Rank}>
                        {gap && <div style={{ textAlign: "center", color: C.line, fontSize: 2.4 * u }}>...</div>}
                        <div style={{ display: "flex", alignItems: "center", gap: 2 * u, fontSize: 3 * u, borderBottom: `1px solid ${C.line}`, padding: `${0.6 * u}px 0`, color: row.Me ? C.gold : C.green }}>
                            <b style={{ width: 8 * u }}>#{row.Rank}</b>
                            {row.AvatarUrl ? <img src={row.AvatarUrl} alt="" style={{ width: 6 * u, height: 6 * u, imageRendering: "pixelated" }} /> : <span style={{ width: 6 * u }} />}
                            <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{(row.Name || "").toUpperCase()}</div>
                                <div style={{ fontSize: 1.9 * u, color: C.dim }}>{row.BorfologistId}</div>
                            </div>
                            <b>{fmtShort(row.Seconds)}</b>
                        </div>
                    </div>
                );
            })}
        </div>
    );
}

const STATUS = { untested: "UNTESTED", ready: "READY TO PUBLISH", published: "PUBLISHED" };
export const statusLabel = (s) => STATUS[s] || String(s || "").toUpperCase();
export const diffLabel = (d) => (d ? `${"★".repeat(d)}${"☆".repeat(5 - d)}` : "Calibrating");

export function MazeCard({ u, m, onClick }) {
    return (
        <div onClick={onClick} style={{ width: "94%", border: `1px solid ${C.line}`, borderRadius: u, padding: 1.6 * u, boxSizing: "border-box", cursor: "pointer" }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 3.2 * u, fontWeight: 700 }}>
                <span>{m.Title || m.Reference}</span>
                {m.IsMine && <span style={{ fontSize: 2.2 * u, color: m.Status === "published" ? C.green : C.gold }}>{statusLabel(m.Status)}</span>}
            </div>
            <div style={{ fontSize: 2.3 * u, color: C.dim }}>
                {m.Reference} · {diffLabel(m.Difficulty)} · {m.Plays ?? 0} plays · {m.Players ?? 0} BORFs
            </div>
        </div>
    );
}
