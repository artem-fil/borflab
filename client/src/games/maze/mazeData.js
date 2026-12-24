// Демо-лабиринт из спеки (только для тестов/разработки). Коды: W стена, . пол, X червоточина.
export const MAZE = {
    id: "demo-001",
    title: "Test Maze",
    grid: [
        "WWWWWWWWWWWWWWW", "W............XW", "W.WW.WW.WW.WW.W", "W.W...W.W...W.W", "W...W.....W...W",
        "W.WWWWW.WWWWW.W", "W.............W", "W.W..W.W.W..W.W", "W.WWWW.W.WWWW.W", "W......W......W",
        "W....WWWWW....W", "W......W......W", "W.WWWW.W.WWWW.W", "W.W..W.W.W..W.W", "W.............W",
        "W.WWWWW.WWWWW.W", "W...W.....W...W", "W.W...W.W...W.W", "W.WW.WW.WW.WW.W", "WX............W",
        "WWWWWWWWWWWWWWW",
    ],
};

// Файлы для скачивания (положить в public/ или поменять URL)
export const FIELD_GUIDE_URL = "/maze/field-guide.pdf";
export const TEMPLATE_URL = "/maze/maze-template.pdf";
