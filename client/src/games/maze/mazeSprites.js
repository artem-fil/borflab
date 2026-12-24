// Спрайты BORF'а: avatar, idle, walk, hit (по одной картинке; если картинка лента кадров в ряд,
// число кадров берётся из пропорций: ширина / высота).
export const spriteFrames = (img) => (img && img.naturalHeight && img.naturalWidth / img.naturalHeight >= 1.8 ? Math.round(img.naturalWidth / img.naturalHeight) : 1);

// Отражать ли спрайт по горизонтали при движении в сторону (0 вверх, 1 вправо, 2 вниз, 3 влево).
// Исходные кадры считаем смотрящими вправо. Если на деле они смотрят влево, поменять true/false местами.
export const FLIP = [false, false, true, true];

const loadImage = (url) =>
    new Promise((res) => {
        if (!url) return res(null);
        const i = new Image();
        i.onload = () => res(i);
        i.onerror = () => res(null);
        i.src = url;
    });

// urls: { avatar, idle, walk, hit }. Недостающие кадры заменяются соседними, чтобы игра не ломалась.
export async function loadBorfSprites(urls, label, color) {
    const [avatar, idle, walk, hit] = await Promise.all([urls.avatar, urls.idle, urls.walk, urls.hit].map(loadImage));
    const base = idle || avatar || walk || hit;
    return { avatar: avatar || base, idle: base, walk: walk || base, hit: hit || base, letter: (label || "?")[0], color };
}
