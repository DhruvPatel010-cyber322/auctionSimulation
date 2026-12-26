import React, { useState, useEffect, useCallback } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Trophy, Sparkles, LogOut, ArrowRight, UserCircle, AlertCircle } from 'lucide-react';
import { API_BASE_URL as API_URL } from '../config';
import { useAuth } from '../context/AuthContext';
import ArenaBrandMark from '../components/ArenaBrandMark';
import notify from '../utils/notify';

const MainMenuPage = () => {
    const navigate = useNavigate();
    const { user: authUser, loading: authLoading, isAuthenticated, logout } = useAuth();
    const [loading, setLoading] = useState(true);

    const [user, setUser] = useState(null);
    const [username, setUsername] = useState(null);
    const [showUsernameModal, setShowUsernameModal] = useState(false);
    const [newUsername, setNewUsername] = useState('');
    const [error, setError] = useState('');
    const [loadError, setLoadError] = useState('');

    const initValues = useCallback(async () => {
        if (authLoading) return;
        if (isAuthenticated && String(authUser?.role || '').toLowerCase() === 'admin') {
            navigate('/admin', { replace: true });
            return;
        }

        const token = localStorage.getItem('token');
        if (!token) {
            navigate('/email-login', { replace: true });
            return;
        }

        setLoading(true);
        setLoadError('');
        try {
            const userRes = await fetch(`${API_URL}/api/v2/auth/profile-status`, {
                method: 'GET',
                headers: { 'Authorization': `Bearer ${token}` }
            });

            if (userRes.ok) {
                const userData = await userRes.json();
                if (String(userData?.role || '').toLowerCase() === 'admin') {
                    navigate('/admin', { replace: true });
                    return;
                }
                setUser(userData);
                if (userData.username) {
                    setUsername(userData.username);
                } else {
                    setShowUsernameModal(true);
                }
            } else if (userRes.status === 401 || userRes.status === 404) {
                await logout();
                navigate('/email-login?reason=session_expired', { replace: true });
            } else {
                const errData = await userRes.json().catch(() => null);
                setLoadError(errData?.message || 'Unable to verify your profile session.');
            }
        } catch (err) {
            console.error('Failed to fetch initial user data', err);
            setLoadError('Unable to reach server to load your account profile. Please retry.');
        } finally {
            setLoading(false);
        }
    }, [authLoading, isAuthenticated, authUser?.role, navigate, logout]);

    useEffect(() => {
        initValues();
    }, [initValues]);

    const handleSaveUsername = async (e) => {
        if (e) e.preventDefault();
        const trimmed = newUsername.trim();
        if (!trimmed || trimmed.length < 3 || trimmed.length > 30 || !/^[a-zA-Z0-9_.]+$/.test(trimmed)) {
            setError('Username must be 3–30 characters using letters, numbers, underscores, or periods.');
            return;
        }
        setError('');
        const token = localStorage.getItem('token');

        try {
            const res = await fetch(`${API_URL}/api/v2/auth/set-username`, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ username: trimmed })
            });

            const data = await res.json();
            if (res.ok) {
                setUsername(data.username);
                setShowUsernameModal(false);
                notify.success('Username saved!');
            } else {
                setError(data.message || 'Failed to set username. It may be taken.');
            }
        } catch {
            setError('Network error while saving username. Please try again.');
        }
    };

    const handleLogout = async () => {
        await logout();
        navigate('/email-login', { replace: true });
    };

    if (loading) {
        return (
            <div className="min-h-[100dvh] bg-slate-50 flex items-center justify-center">
                <div className="flex flex-col items-center gap-3">
                    <div className="w-10 h-10 border-4 border-emerald-600 border-t-transparent rounded-full animate-spin" />
                    <p className="text-slate-500 text-sm font-bold">Loading Arena...</p>
                </div>
            </div>
        );
    }

    return (
        <div
            className="min-h-[100dvh] bg-slate-50 flex flex-col items-center justify-center px-4 py-5 sm:py-10"
            style={{
                paddingTop: 'max(1rem, env(safe-area-inset-top))',
                paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom))'
            }}
        >
            <div className="w-full max-w-3xl space-y-4 sm:space-y-6">
                {/* Compact Branded Top Bar */}
                <div className="flex items-center justify-between gap-3">
                    <ArenaBrandMark size="sm" theme="light" />
                    <div className="flex items-center gap-2 shrink-0">
                        <Link
                            to="/profile"
                            state={{ from: '/main-menu' }}
                            aria-label="Open profile settings"
                            className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded-xl bg-white border border-slate-200 text-slate-700 hover:text-emerald-700 hover:border-emerald-300 hover:bg-emerald-50/50 active:bg-emerald-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 text-xs font-bold transition-colors shadow-sm whitespace-nowrap"
                        >
                            <UserCircle size={15} aria-hidden="true" />
                            <span>Profile</span>
                        </Link>
                        <button
                            type="button"
                            onClick={handleLogout}
                            className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[38px] rounded-xl bg-white border border-slate-200 text-slate-600 hover:text-red-600 hover:border-red-200 hover:bg-red-50/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400/50 text-xs font-bold transition-colors shadow-sm whitespace-nowrap"
                        >
                            <LogOut size={14} aria-hidden="true" />
                            <span>Sign Out</span>
                        </button>
                    </div>
                </div>

                {/* Compact Greeting Header */}
                <div className="text-left">
                    <h1 className="text-xl sm:text-3xl font-black text-slate-900 tracking-tight leading-tight">
                        Choose Your Mode
                    </h1>
                    <p className="text-xs sm:text-sm text-slate-500 font-medium mt-0.5 truncate">
                        Welcome back, <span className="text-emerald-700 font-bold">{username || user?.email || 'Player'}</span>
                    </p>
                </div>

                {loadError && (
                    <div className="p-3.5 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-xs sm:text-sm font-semibold flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                            <AlertCircle size={16} className="shrink-0" aria-hidden="true" />
                            <span>{loadError}</span>
                        </div>
                        <button
                            type="button"
                            onClick={initValues}
                            className="px-3 py-1.5 rounded-xl bg-red-600 text-white text-xs font-bold hover:bg-red-700 shrink-0"
                        >
                            Retry
                        </button>
                    </div>
                )}

                {/* Compact Game Mode Cards — both comfortably visible on mobile */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 sm:gap-5">
                    {/* Auction Arena Mode */}
                    <button
                        type="button"
                        onClick={() => navigate('/tournaments')}
                        className="group text-left relative overflow-hidden rounded-2xl sm:rounded-3xl bg-white border border-slate-200 shadow-sm hover:shadow-lg hover:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 transition-all duration-200 flex flex-col justify-between p-4 sm:p-6"
                    >
                        <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-emerald-500 to-teal-600" />
                        <div>
                            <div className="flex items-center gap-3 mb-2.5 sm:mb-4">
                                <div className="w-11 h-11 sm:w-12 sm:h-12 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0 group-hover:bg-emerald-600 group-hover:text-white transition-colors">
                                    <Trophy size={22} aria-hidden="true" />
                                </div>
                                <div>
                                    <h2 className="text-lg sm:text-2xl font-black text-slate-900 tracking-tight leading-tight">
                                        Auction Arena
                                    </h2>
                                    <span className="text-[11px] font-semibold text-emerald-700">Live Franchise Auctions</span>
                                </div>
                            </div>
                            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed mb-4 sm:mb-6">
                                Join tournaments, claim your franchise, bid in live sets, manage retention, RTM, trades, and Playing XI.
                            </p>
                        </div>
                        <span className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-black text-emerald-700 uppercase tracking-wide group-hover:gap-2.5 transition-all">
                            Enter Auction <ArrowRight size={16} aria-hidden="true" />
                        </span>
                    </button>

                    {/* Fantasy Cricket Mode (Dream11 — internals untouched) */}
                    <button
                        type="button"
                        onClick={() => navigate('/fantasy')}
                        className="group text-left relative overflow-hidden rounded-2xl sm:rounded-3xl bg-gradient-to-br from-slate-900 via-slate-900 to-rose-950 text-white border border-slate-800 shadow-sm hover:shadow-lg hover:border-rose-500/70 focus:outline-none focus:ring-2 focus:ring-rose-500/40 transition-all duration-200 flex flex-col justify-between p-4 sm:p-6"
                    >
                        <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-rose-500 to-orange-400" />
                        <div>
                            <div className="flex items-center gap-3 mb-2.5 sm:mb-4">
                                <div className="w-11 h-11 sm:w-12 sm:h-12 rounded-xl bg-white/10 text-rose-300 border border-white/15 flex items-center justify-center shrink-0 group-hover:bg-rose-500 group-hover:text-white transition-colors">
                                    <Sparkles size={22} aria-hidden="true" />
                                </div>
                                <div>
                                    <h2 className="text-lg sm:text-2xl font-black text-white tracking-tight leading-tight">
                                        Fantasy Cricket
                                    </h2>
                                    <span className="text-[11px] font-semibold text-rose-300">Match-by-Match Contests</span>
                                </div>
                            </div>
                            <p className="text-xs sm:text-sm text-slate-300 leading-relaxed mb-4 sm:mb-6">
                                Pick upcoming matches, build a 100-credit Playing XI, and compete on daily leaderboards.
                            </p>
                        </div>
                        <span className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-black text-rose-300 uppercase tracking-wide group-hover:gap-2.5 transition-all">
                            Play Fantasy <ArrowRight size={16} aria-hidden="true" />
                        </span>
                    </button>
                </div>
            </div>

            {/* Username Setup Modal */}
            {showUsernameModal && (
                <div className="fixed inset-0 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center z-50 p-4">
                    <form
                        onSubmit={handleSaveUsername}
                        className="bg-white rounded-3xl p-5 sm:p-7 max-w-md w-full max-h-[90dvh] overflow-y-auto shadow-2xl space-y-4"
                    >
                        <div className="flex flex-col items-center text-center">
                            <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center mb-3">
                                <UserCircle size={28} aria-hidden="true" />
                            </div>
                            <h2 className="text-xl font-black text-slate-900">Create Your Username</h2>
                            <p className="text-xs sm:text-sm text-slate-500 mt-1">
                                Choose a unique display ID for auctions, franchises, and leaderboards.
                            </p>
                        </div>

                        {error && (
                            <div role="alert" className="p-2.5 bg-red-50 border border-red-200 text-red-700 font-semibold text-xs text-center rounded-xl">
                                {error}
                            </div>
                        )}

                        <div className="space-y-1">
                            <label htmlFor="setup-username" className="text-[11px] font-bold text-slate-600 uppercase tracking-wider ml-0.5 block">
                                Username
                            </label>
                            <input
                                id="setup-username"
                                type="text"
                                value={newUsername}
                                onChange={(e) => setNewUsername(e.target.value)}
                                className="w-full min-h-[46px] px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500 outline-none font-bold text-slate-900 text-base"
                                placeholder="e.g. MasterStrategist"
                                autoComplete="username"
                                autoFocus
                            />
                            <p className="text-[11px] text-slate-400">3–30 characters: letters, numbers, `_`, or `.`</p>
                        </div>

                        <button
                            type="submit"
                            disabled={!newUsername.trim()}
                            className="w-full min-h-[46px] py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm rounded-xl shadow-md transition-colors disabled:opacity-50"
                        >
                            Save Username &amp; Continue
                        </button>
                    </form>
                </div>
            )}
        </div>
    );
};

export default MainMenuPage;
