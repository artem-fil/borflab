import { useIdentityToken, useLogin, usePrivy } from "@privy-io/react-auth";
import { Navigate, Route, Routes, useLocation, useParams } from "react-router-dom";

import AdminLogin from "@components/AdminLogin";
import NavMenu from "@components/NavMenu";
import Splash from "@components/Splash";
import Counter from "@screens/Counter";
import Dashboard from "@screens/Dashboard";
import Gallery from "@screens/Gallery";
import Games from "@screens/Games";
import Home from "@screens/Home";
import Lab from "@screens/Lab";
import Leaderboard from "@screens/Leaderboard";
import Library from "@screens/Library";
import Play from "@screens/Play";
import Policy from "@screens/Policy";
import Profile from "@screens/Profile";
import Shop from "@screens/Shop";
import Signup from "@screens/Signup";
import Storage from "@screens/Storage";
import Swapomat from "@screens/Swapomat";
import AdminAccess from "@screens/admin/AdminAccess";
import AdminBalance from "@screens/admin/AdminBalance";
import AdminShell from "@screens/admin/AdminShell";
import Welcome from "@screens/Welcome";
import { useEffect, useState } from "react";

import api from "./api";
import { gamesPath } from "./routes";
import store from "./store";

// /play/:gameId без монстра → каталог игр с открытым диалогом выбора
function PlayRedirect() {
    const { gameId } = useParams();
    return <Navigate to={gamesPath({ pick: gameId })} replace />;
}

export default function App() {
    const { ready, authenticated, logout } = usePrivy();
    const { identityToken } = useIdentityToken();
    const location = useLocation();
    const [syncing, setSyncing] = useState(false);
    const [minTimeElapsed, setMinTimeElapsed] = useState(false);
    const [isExiting, setIsExiting] = useState(false);
    const [borfId, setBorfId] = useState(null);
    const [showSplash, setShowSplash] = useState(true);

    useEffect(() => {
        const timer = setTimeout(() => {
            setMinTimeElapsed(true);
        }, 5000);

        return () => clearTimeout(timer);
    }, []);

    useEffect(() => {
        if (ready && minTimeElapsed) {
            setIsExiting(true);
            const exitTimer = setTimeout(() => {
                setShowSplash(false);
            }, 300);
            return () => clearTimeout(exitTimer);
        }
    }, [ready, minTimeElapsed]);

    useEffect(() => {
        const handlePageShow = (event) => {
            if (event.persisted) {
                console.log("🔄 iPhone bfcache detected - refreshing data");
                window.location.reload();
            }
        };

        window.addEventListener("pageshow", handlePageShow);

        return () => {
            window.removeEventListener("pageshow", handlePageShow);
        };
    }, []);

    const [displayLocation, setDisplayLocation] = useState(location);
    const [transitionStage, setTransitionStage] = useState("fadeIn");

    useEffect(() => {
        if (location !== displayLocation) {
            setTransitionStage("fadeOut");
        }
    }, [location, displayLocation]);

    const handleAnimationEnd = () => {
        if (transitionStage === "fadeOut") {
            setTransitionStage("fadeIn");
            setDisplayLocation(location);
        }
    };

    const { login } = useLogin({
        onComplete: (user, isNewUser) => {
            const performSync = async () => {
                if (isNewUser || !user.wasAlreadyAuthenticated) {
                    try {
                        setSyncing(true);
                        const syncedUser = await api.syncUser(user);
                        setBorfId(syncedUser.BorfId);
                    } catch (err) {
                        console.error("Sync error:", err);
                        await logout();
                    } finally {
                        setSyncing(false);
                    }
                } else {
                    console.log("User identification verified from cache");
                }
            };

            performSync();
        },
    });

    const bgMap = {
        "/library": "bg-[#ddcfb7]",
        "/shop": "bg-[#ddcfb7]",
        "/storage": "bg-black",
        "/games": "bg-[#ddcfb7]",
        "/leaderboard": "bg-[#ddcfb7]",
    };
    // админка: без сплэша, со своим экраном входа (виджет Privy открывается кнопкой)
    const isAdmin = location.pathname === "/admin" || location.pathname.startsWith("/admin/");

    const bgClass = isAdmin ? "bg-gray-950" : (bgMap[location.pathname] ?? "bg-app");

    if (!ready && isAdmin) {
        return (
            <div className="flex items-center justify-center w-screen h-screen bg-gray-950 text-gray-500 text-sm">
                loading...
            </div>
        );
    }

    if (showSplash && !isAdmin) {
        return (
            <div
                className={`flex flex-col bg-cover bg-bottom bg-no-repeat relative w-screen h-screen overflow-hidden font-plex py-6 bg-app 
                transition-opacity duration-100 ease-in-out ${isExiting ? "opacity-0" : "opacity-100"}`}
            >
                <Splash />
            </div>
        );
    }
    if (!authenticated || !identityToken) {
        if (isAdmin) {
            if (authenticated) {
                // вошёл, но identity token ещё не пришёл
                return (
                    <div className="flex items-center justify-center w-screen h-screen bg-gray-950 text-gray-500 text-sm">
                        loading...
                    </div>
                );
            }
            return <AdminLogin login={login} />;
        }
        return (
            <div
                className={`flex flex-col bg-cover bg-bottom bg-no-repeat relative w-screen h-screen overflow-hidden font-plex py-6 bg-app`}
            >
                <Signup login={login} />
            </div>
        );
    }
    store.setBorfId(borfId);
    store.setToken(identityToken);

    return (
        <div
            className={`transition-opacity duration-150 flex flex-col bg-cover bg-bottom bg-no-repeat relative min-w-80 w-screen h-screen overflow-hidden font-plex ${bgClass} transition-opacity duration-150 ${
                transitionStage === "fadeIn" ? "opacity-100" : "opacity-0"
            }`}
            onTransitionEnd={handleAnimationEnd}
        >
            <Routes location={displayLocation}>
                <Route path="/" element={<Home />} />
                <Route path="/lab" element={<Lab />} />
                <Route path="/library" element={<Library />} />
                <Route path="/profile" element={<Profile />} />
                <Route path="/storage" element={<Storage />} />
                <Route path="/shop" element={<Shop />} />
                <Route path="/swapomat/:monsterId?" element={<Swapomat />} />
                <Route path="/counter" element={<Counter />} />
                <Route path="/policy" element={<Policy />} />
                <Route path="/games" element={<Games />} />
                <Route path="leaderboard" element={<Leaderboard />} />
                <Route path="/play/:gameId/:monsterId" element={<Play />} />
                <Route path="/play/:gameId" element={<PlayRedirect />} />
                <Route path="/admin" element={<AdminShell />}>
                    <Route index element={<Dashboard />} />
                    <Route path="gallery" element={<Gallery />} />
                    <Route path="balance" element={<AdminBalance />} />
                    <Route path="access" element={<AdminAccess />} />
                </Route>
                <Route path="/gallery" element={<Navigate to="/admin/gallery" replace />} />
                <Route path="*" element={<Welcome />} />
            </Routes>
            {location.pathname !== "/welcome" &&
                !isAdmin &&
                !location.pathname.startsWith("/play/") &&
                authenticated && <NavMenu />}
        </div>
    );
}
