// Тонкая обёртка над общим audio приложения (как в Dodge).
// TODO: раскомментировать и поправить путь, тогда звук и переключатель в Settings заработают:
// import audio from "@lib/audio";
const audio = null;

export const sfx = {
    play: (name, opts) => audio?.play(name, opts),
    unlock: () => audio?.unlock?.(),
    isMuted: () => (audio ? audio.isMuted() : true),
    setMuted: (v) => audio?.setMuted(v),
    connected: !!audio,
};
