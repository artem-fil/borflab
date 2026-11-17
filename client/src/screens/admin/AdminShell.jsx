import { usePrivy } from "@privy-io/react-auth";
import { useEffect, useState } from "react";
import { Outlet } from "react-router-dom";
import api from "../../api";

const FULL = "flex flex-col items-center justify-center gap-3 w-screen h-screen bg-gray-950 text-gray-500 text-sm";

/**
 * Обёртка всех страниц /admin/*: один раз спрашивает у сервера, кто я и какая у меня роль,
 * и отдаёт её дочерним страницам через контекст роута.
 */
export default function AdminShell() {
    const { user, logout } = usePrivy();
    const [state, setState] = useState({ status: "loading" });
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        let off = false;
        setState({ status: "loading" });
        api.getMe()
            .then((me) => !off && setState({ status: "ok", me }))
            .catch((e) => !off && setState({ status: e.status === 403 ? "forbidden" : "error" }));
        return () => {
            off = true;
        };
    }, [attempt]);

    if (state.status === "loading") return <div className={FULL}>loading...</div>;

    if (state.status === "forbidden") {
        return (
            <div className={FULL}>
                <p>No access{user?.email?.address ? ` for ${user.email.address}` : ""}.</p>
                <p className="text-xs">Ask an admin to grant you access, then sign in again.</p>
                <button onClick={logout} className="mt-2 text-xs px-3 py-1 rounded bg-gray-800 text-gray-300">
                    sign out
                </button>
            </div>
        );
    }

    if (state.status === "error") {
        return (
            <div className={FULL}>
                <p>Couldn't reach the server.</p>
                <button
                    onClick={() => setAttempt((n) => n + 1)}
                    className="text-xs px-3 py-1 rounded bg-gray-800 text-gray-300"
                >
                    retry
                </button>
            </div>
        );
    }

    const { me } = state;
    return <Outlet context={{ me, isAdmin: me.Role === "admin" }} />;
}
