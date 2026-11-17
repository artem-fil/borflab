import AdminHeader from "@components/AdminHeader";
import { useCallback, useEffect, useState } from "react";
import { useOutletContext } from "react-router-dom";
import api from "../../api";

const btn = "text-xs px-3 py-1.5 rounded font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed";
const fmtDate = (s) => (s ? new Date(s).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }) : "");

export default function AdminAccess() {
    const { me, isAdmin } = useOutletContext();

    const [staff, setStaff] = useState(null);
    const [loadError, setLoadError] = useState(null);
    const [email, setEmail] = useState("");
    const [role, setRole] = useState("viewer");
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState(null); // { ok, text }
    const [copied, setCopied] = useState(false);

    const load = useCallback(async () => {
        try {
            const r = await api.getStaff();
            setStaff(r.Staff ?? []);
            setLoadError(null);
        } catch (e) {
            setLoadError(e.message);
        }
    }, []);

    useEffect(() => {
        if (isAdmin) load();
    }, [isAdmin, load]);

    async function run(action, okText) {
        setBusy(true);
        setMessage(null);
        try {
            await action();
            await load();
            setMessage({ ok: true, text: okText });
            return true;
        } catch (e) {
            setMessage({ ok: false, text: e.message });
            return false;
        } finally {
            setBusy(false);
        }
    }

    async function grant(e) {
        e.preventDefault();
        const addr = email.trim().toLowerCase();
        if (!addr) return;
        const ok = await run(() => api.putStaff(addr, role), `${addr} is now ${role}.`);
        if (ok) setEmail("");
    }

    const adminUrl = `${window.location.origin}/admin`;
    async function copyLink() {
        try {
            await navigator.clipboard.writeText(adminUrl);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        } catch {
            /* буфер недоступен — ссылку видно на экране */
        }
    }

    return (
        <div className="flex-1 min-h-0 flex flex-col bg-gray-950 text-gray-100">
            <AdminHeader />
            <div className="flex-1 min-h-0 overflow-y-auto">
                <div className="max-w-2xl mx-auto p-4 flex flex-col gap-4">
                    {!isAdmin ? (
                        <p className="text-sm text-gray-500">Only admins can manage access.</p>
                    ) : (
                        <>
                            <section className="bg-gray-900 border border-gray-800 rounded-lg p-3 flex flex-col gap-3">
                                <div className="text-[11px] font-bold text-gray-400 uppercase tracking-wider">
                                    Grant access
                                </div>
                                <form onSubmit={grant} className="flex flex-wrap gap-2">
                                    <input
                                        type="email"
                                        value={email}
                                        onChange={(e) => setEmail(e.target.value)}
                                        placeholder="investor@example.com"
                                        className="flex-1 min-w-48 bg-gray-950 text-xs text-gray-200 border border-gray-800 focus:border-blue-500 rounded px-2 py-1.5 outline-none"
                                    />
                                    <select
                                        value={role}
                                        onChange={(e) => setRole(e.target.value)}
                                        className="bg-gray-950 text-xs text-gray-200 border border-gray-800 rounded px-2 py-1.5 outline-none"
                                    >
                                        <option value="viewer">viewer (read only)</option>
                                        <option value="admin">admin (can edit)</option>
                                    </select>
                                    <button
                                        type="submit"
                                        disabled={busy || !email.trim()}
                                        className={`${btn} bg-blue-700 hover:bg-blue-600 text-white`}
                                    >
                                        Grant
                                    </button>
                                </form>
                                <p className="text-[11px] text-gray-500 leading-snug">
                                    The person doesn't need an account yet. They open the link below, enter this exact email
                                    in the sign-in window and confirm it with the code Privy sends. Access is matched by
                                    email, case doesn't matter.
                                </p>
                                <div className="flex items-center gap-2">
                                    <code className="text-[11px] text-gray-400 bg-gray-950 border border-gray-800 rounded px-2 py-1 truncate">
                                        {adminUrl}
                                    </code>
                                    <button onClick={copyLink} className={`${btn} bg-gray-800 hover:bg-gray-700 text-gray-300`}>
                                        {copied ? "Copied" : "Copy"}
                                    </button>
                                </div>
                                {message && (
                                    <p className={`text-xs ${message.ok ? "text-emerald-400" : "text-red-400"}`}>
                                        {message.text}
                                    </p>
                                )}
                            </section>

                            <section className="bg-gray-900 border border-gray-800 rounded-lg p-3">
                                <div className="text-[11px] font-bold text-gray-400 uppercase tracking-wider mb-2">
                                    People with access
                                </div>
                                {loadError && <p className="text-xs text-red-400">Couldn't load: {loadError}</p>}
                                {!staff && !loadError && <p className="text-xs text-gray-500">loading...</p>}
                                {staff && (
                                    <ul className="flex flex-col divide-y divide-gray-800">
                                        {staff.map((s) => {
                                            const mine = s.Email === me.Email;
                                            return (
                                                <li key={s.Email} className="py-2 flex items-center gap-3">
                                                    <div className="flex-1 min-w-0">
                                                        <div className="text-xs text-gray-200 truncate">
                                                            {s.Email}
                                                            {mine && <span className="ml-2 text-[10px] text-gray-500">you</span>}
                                                        </div>
                                                        <div className="text-[10px] text-gray-600">
                                                            {s.AddedBy ? `added by ${s.AddedBy}` : ""} {fmtDate(s.Created)}
                                                        </div>
                                                    </div>
                                                    <select
                                                        value={s.Role}
                                                        disabled={busy || mine}
                                                        onChange={(e) =>
                                                            run(
                                                                () => api.putStaff(s.Email, e.target.value),
                                                                `${s.Email} is now ${e.target.value}.`
                                                            )
                                                        }
                                                        className="bg-gray-950 text-xs text-gray-300 border border-gray-800 rounded px-2 py-1 outline-none disabled:opacity-50"
                                                    >
                                                        <option value="viewer">viewer</option>
                                                        <option value="admin">admin</option>
                                                    </select>
                                                    <button
                                                        disabled={busy || mine}
                                                        onClick={() =>
                                                            window.confirm(`Revoke access for ${s.Email}?`) &&
                                                            run(() => api.removeStaff(s.Email), `${s.Email} removed.`)
                                                        }
                                                        className="text-xs text-gray-500 hover:text-red-400 disabled:opacity-30 disabled:hover:text-gray-500"
                                                    >
                                                        remove
                                                    </button>
                                                </li>
                                            );
                                        })}
                                    </ul>
                                )}
                            </section>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
