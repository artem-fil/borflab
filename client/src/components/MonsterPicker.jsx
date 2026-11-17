import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import api from "../api";

const PAGE = 9; // сервер отдаёт не больше 9 монстров за запрос
const MAX_PAGES = 10;

/** Диалог выбора монстра. Ничего не знает про роуты: наружу отдаёт onPick(monster). */
export default function MonsterPicker({ title, onPick, onClose }) {
    const [monsters, setMonsters] = useState([]);
    const [demo, setDemo] = useState(null);
    const [page, setPage] = useState(0); // сколько страниц уже загружено
    const [hasMore, setHasMore] = useState(false);
    const [status, setStatus] = useState("loading"); // loading | ok | error

    const loadNext = useCallback(async (nextPage) => {
        setStatus("loading");
        try {
            const r = await api.getMonsters({ page: nextPage, limit: PAGE });
            const batch = r?.Monsters ?? [];
            setMonsters((prev) => {
                const seen = new Set(prev.map((m) => m.Id));
                return [...prev, ...batch.filter((m) => !seen.has(m.Id))];
            });
            setPage(nextPage);
            // не полагаемся на Pages: он считается иначе, чем список
            setHasMore(batch.length === PAGE && nextPage < MAX_PAGES);
            setStatus("ok");
        } catch {
            setStatus("error");
        }
    }, []);

    useEffect(() => {
        loadNext(1);
        // демо-монстр приходит только сотрудникам, остальным null
        api.getDemoMonster()
            .then((r) => setDemo(r?.Monster ?? null))
            .catch(() => {});
    }, [loadNext]);

    useEffect(() => {
        const onKey = (e) => e.key === "Escape" && onClose();
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose]);

    const list = demo ? [{ ...demo, __demo: true }, ...monsters.filter((m) => m.Id !== demo.Id)] : monsters;

    return (
        <div
            className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60"
            onClick={onClose}
            role="dialog"
            aria-modal="true"
        >
            <div
                className="w-full max-w-md max-h-[80vh] flex flex-col rounded-t-3xl sm:rounded-3xl border-2 border-black bg-[#ddcfb7] text-black overflow-hidden"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="flex items-center justify-between px-4 py-3 border-b-2 border-black">
                    <h3 className="font-bold text-lg">{title ?? "Choose a monster"}</h3>
                    <button onClick={onClose} aria-label="close" className="text-2xl leading-none px-2">
                        ×
                    </button>
                </div>

                <div className="flex-grow overflow-y-auto p-3">
                    {list.length > 0 && (
                        <ul className="grid grid-cols-3 gap-2">
                            {list.map((m) => (
                                <li key={m.Id}>
                                    <button
                                        onClick={() => onPick(m)}
                                        className="relative w-full flex flex-col items-center gap-1 p-2 rounded-2xl border-2 border-black bg-white/60 active:scale-95 transition-transform"
                                    >
                                        {m.__demo && (
                                            <span className="absolute -top-2 left-2 rounded bg-purple-700 text-white text-[9px] font-bold px-1.5 py-0.5">
                                                DEMO
                                            </span>
                                        )}
                                        {m.ThumbUrl || m.ImageUrl ? (
                                            <img
                                                src={m.ThumbUrl || m.ImageUrl}
                                                alt=""
                                                draggable={false}
                                                className="w-full aspect-square object-contain"
                                            />
                                        ) : (
                                            <div className="w-full aspect-square" />
                                        )}
                                        <span className="text-xs font-bold truncate w-full text-center">{m.Name}</span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}

                    {status === "loading" && <p className="text-center py-6 text-sm">Loading…</p>}

                    {status === "error" && (
                        <div className="text-center py-6 flex flex-col items-center gap-3">
                            <p className="text-sm">Couldn't load your monsters.</p>
                            <button
                                onClick={() => loadNext(page + 1)}
                                className="px-4 py-2 rounded-xl border-2 border-black font-bold text-sm"
                            >
                                Retry
                            </button>
                        </div>
                    )}

                    {status === "ok" && list.length === 0 && (
                        <div className="text-center py-8 flex flex-col items-center gap-3">
                            <p className="text-sm">You don't have any monsters yet.</p>
                            <Link to="/lab" className="px-4 py-2 rounded-xl border-2 border-black font-bold text-sm">
                                Go to the Lab
                            </Link>
                        </div>
                    )}

                    {status === "ok" && hasMore && (
                        <div className="flex justify-center pt-3">
                            <button
                                onClick={() => loadNext(page + 1)}
                                className="px-4 py-2 rounded-xl border-2 border-black font-bold text-sm"
                            >
                                Show more
                            </button>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
