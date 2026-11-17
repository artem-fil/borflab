export default function AdminLogin({ login }) {
    return (
        <div className="flex flex-col items-center justify-center gap-6 w-screen h-screen bg-gray-950 text-gray-100">
            <h1 className="text-sm font-bold text-gray-400 tracking-widest">BORFLAB DASHBOARD</h1>
            <button
                onClick={login}
                className="px-6 py-3 rounded bg-blue-700 hover:bg-blue-600 transition-colors text-sm font-medium text-white"
            >
                Sign in with email
            </button>
        </div>
    );
}
