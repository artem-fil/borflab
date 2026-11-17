import MonsterPicker from "@components/MonsterPicker";
import { useEffect, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import api from "../api";
import { GAMES } from "../config.js";
import { playPath } from "../routes";

/**
 * Каталог игр. Состояние живёт в URL:
 *   /games                    — монстр не выбран, клик по игре открывает диалог
 *   /games?monster=12         — клик по игре сразу ведёт на /play/:game/12
 *   /games?pick=dodge         — открыть диалог выбора монстра для dodge (сюда редиректит /play/dodge)
 */
export default function Games() {
    const navigate = useNavigate();
    const location = useLocation();
    const [params, setParams] = useSearchParams();

    const monsterId = Number(params.get("monster")) || null;
    const pickId = params.get("pick");

    const [monster, setMonster] = useState(null);
    const [stats, setStats] = useState(null);
    const [picking, setPicking] = useState(() => (GAMES[pickId]?.active ? pickId : null));

    const dropParam = (name) =>
        setParams(
            (p) => {
                p.delete(name);
                return p;
            },
            { replace: true },
        );

    // имя монстра для шапки; если монстра нет/чужой — молча работаем как «без монстра»
    useEffect(() => {
        if (!monsterId) {
            setMonster(null);
            setStats(null);
            return;
        }
        let off = false;
        api.getMonster(monsterId)
            .then((r) => !off && setMonster(r.Monster))
            .catch(() => {
                if (off) return;
                setMonster(null);
                dropParam("monster");
            });
        api.getGameStats(monsterId)
            .then((r) => !off && setStats(r.Stats))
            .catch(() => {});
        return () => {
            off = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [monsterId]);

    const closePicker = () => {
        setPicking(null);
        if (pickId) dropParam("pick");
    };

    const handleSelectGame = (game) => {
        if (!game.active) return;
        if (monsterId) navigate(playPath(game.id, monsterId));
        else setPicking(game.id);
    };

    const goBack = () => (location.key !== "default" ? navigate(-1) : navigate("/library", { replace: true }));

    return (
        <div className="flex-grow flex flex-col items-center min-h-0 overflow-hidden">
            <div className="w-full flex items-center gap-3 px-4 py-4">
                <button
                    onClick={goBack}
                    className="w-6 h-6 p-0 bg-transparent border-none text-white text-xl leading-none"
                    aria-label="back"
                >
                    ←
                </button>
                <div className="flex flex-col">
                    <h2 className="text-white font-bold text-xl">Choose a game</h2>
                    {monster && <span className="text-xs">Playing as {monster.Name}</span>}
                </div>
            </div>

            <div className="w-full flex-grow overflow-y-auto px-4 py-2">
                <div className="flex flex-col gap-2 pb-2">
                    {Object.entries(GAMES).map(([id, game]) => (
                        <div
                            key={id}
                            onClick={() => handleSelectGame({ id, ...game })}
                            className={`relative w-full aspect-[2/1] rounded-2xl overflow-hidden border-2 ${
                                game.active
                                    ? "border-black cursor-pointer active:scale-[0.98] transition-transform"
                                    : "border-gray-500 cursor-not-allowed"
                            }`}
                        >
                            {game.image ? (
                                <img
                                    src={game.image}
                                    alt={game.name}
                                    draggable={false}
                                    className={`absolute inset-0 w-full h-full object-cover ${
                                        game.active ? "" : "grayscale opacity-60"
                                    }`}
                                />
                            ) : (
                                <div className="absolute inset-0 flex items-center justify-center bg-white/90 text-7xl">
                                    {game.icon}
                                </div>
                            )}

                            <div className="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/85 via-black/50 to-transparent pointer-events-none" />

                            <div className="absolute inset-x-0 bottom-0 p-3 flex items-end justify-between gap-3">
                                <span className="text-white text-xs leading-tight font-medium drop-shadow flex-1">
                                    {game.active ? game.description : "Coming soon"}
                                </span>

                                {game.active && monsterId && (
                                    <GameBadges
                                        stats={stats?.[id]}
                                        onLeaderboard={(e) => {
                                            e.stopPropagation();
                                            navigate("/leaderboard", { state: { gameId: id, monsterId } });
                                        }}
                                    />
                                )}
                            </div>
                        </div>
                    ))}
                </div>
            </div>

            {picking && (
                <MonsterPicker
                    title={`Play ${GAMES[picking].name} as…`}
                    onClose={closePicker}
                    onPick={(m) => navigate(playPath(picking, m.Id))}
                />
            )}
        </div>
    );
}

function GameBadges({ stats: s, onLeaderboard }) {
    return (
        <div className="flex items-center gap-1.5 shrink-0">
            <button
                onClick={onLeaderboard}
                className="flex items-center gap-1 rounded-full bg-black/50 backdrop-blur-sm px-2 py-1 text-white text-xs font-bold"
            >
                🏆 {s ? `#${s.Rank}` : "—"}
            </button>
            <span className="flex items-center gap-1 rounded-full bg-black/50 backdrop-blur-sm px-2 py-1 text-white text-xs font-bold">
                ⭐ {s ? Number(s.Metrics[s.Primary]).toLocaleString("en-US") : "—"}
            </span>
        </div>
    );
}
