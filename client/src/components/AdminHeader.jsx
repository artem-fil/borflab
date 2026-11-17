import { usePrivy } from "@privy-io/react-auth";
import { NavLink, useOutletContext } from "react-router-dom";

const TAB = "text-xs px-3 py-1 rounded transition-colors";
const tabClass = ({ isActive }) =>
    `${TAB} ${isActive ? "bg-gray-800 text-gray-200 font-medium" : "text-gray-500 hover:bg-gray-800 hover:text-gray-200"}`;

/** Шапка админки. Живёт внутри AdminShell (берёт роль из контекста роута). */
export default function AdminHeader() {
    const { me, isAdmin } = useOutletContext();
    const { logout } = usePrivy();

    return (
        <div className="h-[49px] box-border shrink-0 px-4 border-b border-gray-800 flex items-center">
            <h1 className="text-sm font-bold text-gray-400 tracking-widest shrink-0">BORFLAB DASHBOARD</h1>
            <nav className="flex-1 flex justify-center gap-1">
                <NavLink to="/admin" end className={tabClass}>
                    playground
                </NavLink>
                <NavLink to="/admin/gallery" className={tabClass}>
                    gallery
                </NavLink>
                <NavLink to="/admin/balance" className={tabClass}>
                    balance
                </NavLink>
                {isAdmin && (
                    <NavLink to="/admin/access" className={tabClass}>
                        access
                    </NavLink>
                )}
            </nav>
            <div className="shrink-0 flex items-center gap-2 text-[11px] text-gray-500">
                <span className="hidden md:inline truncate max-w-48">{me.Email}</span>
                <span
                    className={`px-1.5 py-0.5 rounded font-mono text-[10px] border ${
                        isAdmin
                            ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/20"
                            : "bg-gray-800 text-gray-400 border-gray-700"
                    }`}
                >
                    {me.Role}
                </span>
                <button onClick={logout} className="hover:text-gray-200 transition-colors">
                    sign out
                </button>
            </div>
        </div>
    );
}
