import store from "./store.js";

const isProd = !document.location.hostname.endsWith("localhost");
const BASE_URL = isProd ? "https://borflab.com" : "http://127.0.0.1:8282";

async function request(endpoint, options = {}) {
    const { method = "GET", body, timeout = 10000, signal: externalSignal, headers = {}, params = {} } = options;
    const token = store.getToken();

    const controller = new AbortController();
    const { signal } = controller;

    const timeoutId = setTimeout(() => {
        controller.abort(new Error("Timeout"));
    }, timeout);

    if (externalSignal) {
        if (externalSignal.aborted) {
            controller.abort(externalSignal.reason);
        } else {
            externalSignal.addEventListener("abort", () => controller.abort(externalSignal.reason), { once: true });
        }
    }

    const url = new URL(`${BASE_URL}${endpoint}`);

    if (params) {
        Object.entries(params).forEach(([key, value]) => {
            if (value !== undefined && value !== null) {
                url.searchParams.append(key, String(value));
            }
        });
    }

    try {
        const res = await Promise.race([
            fetch(url.toString(), {
                method,
                cache: method === "GET" ? "no-store" : "default",
                headers: {
                    ...(body instanceof FormData ? {} : { "Content-Type": "application/json" }),
                    ...(token ? { Authorization: `Bearer ${token}` } : {}),
                    ...headers,
                },
                ...(body ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}),
                signal,
            }),
            new Promise((_, reject) => setTimeout(() => reject(new Error("Timeout")), timeout)),
        ]);

        if (!res.ok) {
            if (res.status === 401) {
                // Токен протух/невалиден. Раньше тут был редирект на /signup (терял ссылку, на которой
                // человек был). Теперь перезагружаем ту же страницу: Privy обновит токен или покажет вход.
                // Не чаще раза в 30 с, чтобы не уйти в цикл при постоянном 401.
                store.clear();
                store.clearBorfId();
                try {
                    const last = Number(sessionStorage.getItem("last401Reload") || 0);
                    if (Date.now() - last > 30_000) {
                        sessionStorage.setItem("last401Reload", String(Date.now()));
                        window.location.reload();
                    }
                } catch {
                    /* sessionStorage недоступен — просто отдаём ошибку вызывающему */
                }
            }

            const data = await res.json().catch(() => ({}));
            const msg = data.error || data.message || res.statusText;

            const err = new Error(`API Error ${res.status}: ${msg}`);
            err.status = res.status;
            if (res.status === 404) err.notFound = true;
            throw err;
        }

        const contentType = res.headers.get("content-type");
        if (res.status === 204 || !contentType?.includes("application/json")) {
            return null;
        }

        return await res.json();
    } catch (err) {
        if (err.name === "AbortError") {
            const abortError = new Error(err.message === "Timeout" ? "Request timeout" : "Request aborted");
            abortError.aborted = true;
            throw abortError;
        }
        throw err;
    } finally {
        clearTimeout(timeoutId);
    }
}

export default {
    async syncUser(user) {
        return request("/api/users/sync", {
            method: "POST",
            body: {
                id: user.id,
                email: user.email?.address,
                wallet: user.wallet?.address,
            },
        });
    },

    async getStones() {
        return request("/api/stones");
    },

    async getMonsters({ page, limit, sort, order } = {}) {
        return request("/api/monsters", {
            params: {
                page: page ?? 1,
                limit: limit ?? 10,
                sort: sort ?? "created",
                order: order ?? "desc",
                _: Date.now(),
            },
        });
    },

    async getSwapomat({ page, limit, sort, order } = {}) {
        return request("/api/swapomat", {
            params: {
                page: page ?? 1,
                limit: limit ?? 10,
                sort: sort ?? "created",
                order: order ?? "desc",
            },
        });
    },

    async getMonster(id) {
        return request(`/api/monsters/${id}`);
    },

    async analyze(formData) {
        return request("/api/analyze", {
            method: "POST",
            body: formData,
            timeout: 40_000,
        });
    },

    async getTaskStatus(taskId) {
        return request(`/api/task/${taskId}`, {
            timeout: 10000,
        });
    },

    async getMintStatus(experimentId) {
        return request(`/api/mint/${experimentId}`, {
            timeout: 10000,
        });
    },

    async getSwapStatus(signature) {
        return request(`/api/swap/${signature}`, {
            timeout: 5000,
        });
    },

    async mintMonster(id, body) {
        return request(`/api/monsters/${id}`, {
            method: "POST",
            body,
            timeout: 40_000, // несколько Solana RPC вызовов последовательно
        });
    },

    async prepareStoneMint(body) {
        return request(`/api/prepare-stone-mint`, {
            method: "POST",
            body,
        });
    },

    async swapMonster(body) {
        return request(`/api/prepare-monster-swap`, {
            method: "POST",
            body,
        });
    },

    async startSprites(monsterId) {
        return request(`/api/sprites/${monsterId}`, { timeout: 15000 });
    },
    // games

    // Вставить в объект api рядом с getMonsters

    async getGames() {
        return request("/api/games");
    },

    async getGameConfig(gameId) {
        return request(`/api/games/${gameId}/config`);
    },

    // { Stats: { dodge: { Rank, Total, Primary, Metrics: {orbs, seconds} } } }
    async getGameStats(monsterId) {
        return request("/api/games/stats", { params: { monster_id: monsterId, _: Date.now() } });
    },

    // period: day|week|month|year|all, size: full|compact, at: "YYYY-MM-DD" (любая дата внутри нужного периода)
    async getLeaderboard(gameId, { period, metric, monsterId, size, at } = {}) {
        return request(`/api/games/${gameId}/leaderboard`, {
            params: { period, metric, monster_id: monsterId, size, at, _: Date.now() },
        });
    },

    // Чемпион каждого периода. period: day|week|month|year; year — для week/month
    async getLeaderboardHistory(gameId, { period, metric, year } = {}) {
        return request(`/api/games/${gameId}/history`, {
            params: { period, metric, year, _: Date.now() },
        });
    },

    // → { SessionId, Seed }
    async startGameSession(gameId, monsterId) {
        return request(`/api/games/${gameId}/sessions`, { method: "POST", body: { monster_id: monsterId } });
    },

    // → { Record, Rank, Total }
    async finishGameSession(gameId, sessionId, { metrics, moves }) {
        return request(`/api/games/${gameId}/sessions/${sessionId}/finish`, {
            method: "POST",
            body: { metrics, moves },
            timeout: 15000,
        });
    },

    async createPayment(body) {
        return request(`/api/create-payment/`, {
            method: "POST",
            body,
        });
    },

    async getProducts() {
        return request(`/api/products/`);
    },

    async getCounter() {
        return request(`/api/counter/`);
    },

    async openPurchase(purchaseId) {
        return request(`/api/purchases/${purchaseId}`, {
            method: "PUT",
        });
    },

    async debugLog(payload) {
        return request("/api/debug", {
            method: "POST",
            body: payload,
            timeout: 8_000,
        });
    },

    subscribeSSE(key, { onEvent, onError } = {}) {
        const url = new URL(`${BASE_URL}/sse/subscribe/${key}`);
        const es = new EventSource(url.toString());

        const handler = (event) => {
            try {
                if (!event.data) return;

                const data = JSON.parse(event.data);
                onEvent?.(event.type, data);
            } catch (e) {
                console.error("SSE parse error", e, event.data);
            }
        };

        es.addEventListener("progress", handler);
        es.addEventListener("confirmed", handler);
        es.addEventListener("failed", handler);
        es.addEventListener("done", handler);

        es.onerror = (err) => {
            if (es.readyState === EventSource.CLOSED) {
                console.error("SSE Connection closed permanently", err);
                onError?.(err);
            }
        };

        return {
            close: () => {
                console.log("SSE manually closed");
                es.close();
            },
        };
    },

    // dashboard

    async saveGameConfig(gameId, config) {
        return request(`/dashboard/games/${gameId}/config`, {
            method: "PUT",
            body: { config },
        });
    },

    getPrompts() {
        return request("/dashboard/prompts");
    },

    saveActivePrompt(name, payload) {
        return request("/dashboard/prompts/active", {
            method: "PUT",
            body: { name, payload },
        });
    },

    saveSlot(n, name, payload) {
        return request(`/dashboard/prompts/${n}`, {
            method: "PUT",
            body: { name, payload },
        });
    },

    activateSlot(n) {
        return request(`/dashboard/prompts/${n}/activate`, {
            method: "POST",
        });
    },

    clearSlot(n) {
        return request(`/dashboard/prompts/${n}`, {
            method: "DELETE",
        });
    },

    generate(formData) {
        return request("/dashboard/generate", {
            method: "POST",
            body: formData,
            timeout: 30000,
        });
    },

    // access & demo monster
    async getMe() {
        return request("/dashboard/me");
    },

    async getStaff() {
        return request("/dashboard/staff");
    },

    async putStaff(email, role) {
        return request("/dashboard/staff", { method: "PUT", body: { email, role } });
    },

    async removeStaff(email) {
        return request(`/dashboard/staff/${encodeURIComponent(email)}`, { method: "DELETE" });
    },

    // → { Monster: {...} | null }; не-сотрудникам всегда null
    async getDemoMonster() {
        return request("/api/demo-monster");
    },

    async setDemoMonster(monsterId) {
        return request("/dashboard/demo-monster", { method: "PUT", body: { monster_id: monsterId } });
    },

    async clearDemoMonster() {
        return request("/dashboard/demo-monster", { method: "DELETE" });
    },

    async getExperiments(page = 1, filters = {}) {
        const {
            limit = 24,
            onlyTest = true,
            stones,
            biomes,
            qualities,
            rarities,
            sort = "created",
            order = "desc",
        } = filters;
        return request("/dashboard/experiments", {
            params: {
                page,
                limit,
                sort,
                order,
                only_test: onlyTest,
                ...(stones?.length ? { stones: stones.join(",") } : {}),
                ...(biomes?.length ? { biomes: biomes.join(",") } : {}),
                ...(qualities?.length ? { qualities: qualities.join(",") } : {}),
                ...(rarities?.length ? { rarities: rarities.join(",") } : {}),
            },
        });
    },

    // Вставить в объект `export default { ... }` в api.js, рядом с методами игр.
    // Контракт эндпоинтов описан в BACKEND.md.

    async getMazes({ scope = "community", page = 1, limit = 20, random, exclude } = {}) {
        return request("/api/mazes", { params: { scope, page, limit, random, exclude, _: Date.now() } });
    },
    async getMazeMe() {
        return request("/api/mazes/me", { params: { _: Date.now() } });
    },
    async scanMaze(formData) {
        return request("/api/mazes/scan", { method: "POST", body: formData, timeout: 60_000 });
    },
    async createMaze({ grid, title }) {
        return request("/api/mazes", { method: "POST", body: { grid, title } });
    },
    async updateMaze(id, { grid, title }) {
        return request(`/api/mazes/${id}`, { method: "PUT", body: { grid, title } });
    },
    async publishMaze(id) {
        return request(`/api/mazes/${id}/publish`, { method: "POST" });
    },
    // → { SessionId, Seed, Chasers: [...], Unlocks }
    async startMazeSession(mazeId, monsterId, test) {
        return request(`/api/mazes/${mazeId}/sessions`, {
            method: "POST",
            body: { monster_id: monsterId, test: !!test },
        });
    },
    // → { Record, Rank, Total, Best, Score, MazeStatus, MazesCompleted }
    async finishMazeSession(mazeId, sessionId, body) {
        return request(`/api/mazes/${mazeId}/sessions/${sessionId}/finish`, { method: "POST", body, timeout: 15000 });
    },
    // → { Completed, Borfs, Rows: [{ Rank, Name, BorfologistId, AvatarUrl, Seconds, Me }] }
    async getMazeLeaderboard(mazeId, monsterId) {
        return request(`/api/mazes/${mazeId}/leaderboard`, { params: { monster_id: monsterId, _: Date.now() } });
    },
};
