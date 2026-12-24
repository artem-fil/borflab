import LoadingScreen from "@components/LoadingScreen";
import Dodge from "@games/dodge/Dodge";
import Maze from "@games/maze/Maze";
import { useMonsterSprites } from "@hooks/monsterSprites";
import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import api from "../api";
import { gamesPath } from "../routes";

const GAME_COMPONENTS = { dodge: Dodge, maze: Maze };

/**
 * /play/:gameId/:monsterId — единственная точка входа в игру.
 * Порядок: валидируем игру → грузим монстра → готовим спрайты → только потом монтируем игру.
 * Любая проблема = экран ошибки. Подмены на «другого монстра» нет.
 */
export default function Play() {
    const { gameId, monsterId } = useParams();
    const id = Number(monsterId);
    const validId = Number.isInteger(id) && id > 0;
    const Game = GAME_COMPONENTS[gameId];

    const [state, setState] = useState({ status: "loading" });
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        if (!Game || !validId) return;
        let off = false;
        setState({ status: "loading" });
        api.getMonster(id)
            .then((r) => {
                if (off) return;
                if (!r?.Monster) setState({ status: "error", error: { status: 404 } });
                else setState({ status: "ok", monster: r.Monster });
            })
            .catch((error) => !off && setState({ status: "error", error }));
        return () => {
            off = true;
        };
    }, [Game, id, validId, attempt]);

    if (!Game) {
        return <ErrorScreen title="Game not found" text={`There is no game “${gameId}”.`} />;
    }
    if (!validId) {
        return <ErrorScreen title="Bad link" text="This link doesn't point to a valid monster." gameId={gameId} />;
    }
    if (state.status === "loading") return <LoadingScreen monsterName="" progress={0} />;
    if (state.status === "error") {
        const { title, text, canRetry } = describeError(state.error);
        return (
            <ErrorScreen
                title={title}
                text={text}
                gameId={gameId}
                onRetry={canRetry ? () => setAttempt((n) => n + 1) : null}
            />
        );
    }

    return <PlayReady key={state.monster.Id} Game={Game} gameId={gameId} monster={state.monster} />;
}

function PlayReady({ Game, gameId, monster: initial }) {
    const navigate = useNavigate();
    const { status, monster, sprites, staticUrl, progress } = useMonsterSprites(initial);

    if (status === "loading") return <LoadingScreen monsterName={initial.Name} progress={progress} />;

    if (status === "degraded") {
        return (
            <ErrorScreen
                title="Sprites aren't ready"
                text={`We couldn't prepare the animations for ${initial.Name}. Try again in a minute.`}
                gameId={gameId}
                onRetry={() => window.location.reload()}
            />
        );
    }

    return (
        <Game
            sprites={sprites}
            staticUrl={staticUrl}
            monster={monster}
            monsterName={monster.Name}
            monsterId={monster.Id}
            onExit={() => navigate(gamesPath({ monsterId: monster.Id }), { replace: true })}
            onChangeBorf={() => navigate(gamesPath({ pick: gameId }), { replace: true })}
        />
    );
}

function describeError(e) {
    switch (e?.status) {
        case 400:
        case 404:
            // сервер не различает «нет такого» и «не твой», чтобы не раскрывать чужие id
            return {
                title: "Monster not found",
                text: "It doesn't exist or isn't in your collection. The link may be wrong.",
            };
        case 409:
            return {
                title: "Monster isn't ready yet",
                text: "It's still being generated. Check back soon.",
                canRetry: true,
            };
        default:
            return { title: "Connection problem", text: "Couldn't reach the server.", canRetry: true };
    }
}

function ErrorScreen({ title, text, gameId, onRetry }) {
    const navigate = useNavigate();
    const btn = "px-4 py-2 rounded-xl border-2 border-black bg-[#ddcfb7] font-bold text-sm";
    return (
        <div className="flex-grow flex flex-col items-center justify-center gap-4 p-6 text-center text-white">
            <h2 className="text-xl font-bold">{title}</h2>
            <p className="text-sm max-w-xs">{text}</p>
            <div className="flex flex-wrap justify-center gap-2 text-black">
                {onRetry && (
                    <button className={btn} onClick={onRetry}>
                        Retry
                    </button>
                )}
                {gameId && GAME_COMPONENTS[gameId] && (
                    <button className={btn} onClick={() => navigate(gamesPath({ pick: gameId }), { replace: true })}>
                        Pick another monster
                    </button>
                )}
                <button className={btn} onClick={() => navigate("/games", { replace: true })}>
                    Games
                </button>
            </div>
        </div>
    );
}
