// Единое место, где строятся ссылки на игру. Нигде больше URL руками не собираем.
export const playPath = (gameId, monsterId) => `/play/${gameId}/${monsterId}`;

// Каталог игр. Если известен монстр — карточка сразу стартует игру с ним.
// pick=<gameId> — открыть диалог выбора монстра для этой игры.
export const gamesPath = ({ monsterId, pick } = {}) => {
    const q = new URLSearchParams();
    if (monsterId) q.set("monster", monsterId);
    if (pick) q.set("pick", pick);
    const s = q.toString();
    return s ? `/games?${s}` : "/games";
};
