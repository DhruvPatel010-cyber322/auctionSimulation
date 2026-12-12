import React, { useState, useEffect } from 'react';
import { useNavigate, Navigate, useSearchParams } from 'react-router-dom';
import { Trophy, ArrowRight, Lock, Shield, Clock } from 'lucide-react';
import TeamSelector from '../components/TeamSelector';
import { useAuth } from '../context/AuthContext';

import { API_BASE_URL as API_URL } from '../config';


const LoginPage = () => {
    const [teams, setTeams] = useState([]);
    const [teamsLoading, setTeamsLoading] = useState(true);
    const [teamsError, setTeamsError] = useState('');
    const [selectedTeam, setSelectedTeam] = useState(null);
    const [isAdminLogin, setIsAdminLogin] = useState(false);
    const [password, setPassword] = useState('');
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const sessionExpiredReason = searchParams.get('reason') === 'session_expired';
    const { login, user, loading: authLoading } = useAuth(); // AuthContext

    useEffect(() => {
        let cancelled = false;

        const fetchPublicTeams = async () => {
            setTeamsLoading(true);
            setTeamsError('');
            try {
                const res = await fetch(`${API_URL}/api/teams/public`);
                const data = await res.json().catch(() => null);

                if (!res.ok) {
                    throw new Error(data?.message || `Failed to load teams (${res.status})`);
                }
                if (!Array.isArray(data)) {
                    throw new Error('Invalid teams response format from server');
                }
                if (!cancelled) {
                    setTeams(data);
                }
            } catch (err) {
                console.error('Failed to load teams', err);
                if (!cancelled) {
                    setTeams([]);
                    setTeamsError(err.message || 'Failed to load teams');
                }
            } finally {
                if (!cancelled) {
                    setTeamsLoading(false);
                }
            }
        };

        fetchPublicTeams();
        return () => { cancelled = true; };
    }, []);

    const handleLogin = async (e) => {
        e.preventDefault();
        if ((!isAdminLogin && !selectedTeam) || !password) return;

        setLoading(true);
        setError('');

        const targetCode = isAdminLogin ? 'admin' : selectedTeam.id;
        const res = await login(targetCode, password);

        if (res.success) {
            navigate(isAdminLogin ? '/admin' : '/dashboard');
        } else {
            setError(res.message);
        }
        setLoading(false);
    };

    if (!authLoading && user?.role === 'admin') {
        return <Navigate to="/admin" replace />;
    }



    return (
        <div className="min-h-screen bg-gray-900 flex flex-col items-center justify-center relative overflow-hidden text-white font-sans">
            {/* Background Ambience */}
            <div className="absolute top-0 left-0 w-full h-full pointer-events-none">
                <div className="absolute top-[-20%] left-[20%] w-[600px] h-[600px] bg-blue-600/20 blur-[150px] rounded-full"></div>
                <div className="absolute bottom-[-20%] right-[20%] w-[600px] h-[600px] bg-purple-600/20 blur-[150px] rounded-full"></div>
            </div>

            <div className="z-10 w-full max-w-6xl px-4 flex flex-col items-center">

                {/* Header */}
                <div className="text-center mb-12">
                    <div className="inline-flex items-center justify-center w-20 h-20 rounded-full bg-gradient-to-br from-yellow-400 to-orange-600 mb-6 shadow-2xl shadow-orange-500/30 animate-pulse">
                        <Trophy className="text-white" size={40} />
                    </div>
                    <h1 className="text-5xl md:text-6xl font-extrabold tracking-tight mb-4">
                        Auction <span className="text-transparent bg-clip-text bg-gradient-to-r from-blue-400 to-purple-500">Arena</span>
                    </h1>
                    <p className="text-xl md:text-2xl font-bold text-transparent bg-clip-text bg-gradient-to-r from-yellow-400 to-orange-500 mb-2">
                        The Battle for the Best XI
                    </p>
                    <p className="text-gray-400 text-lg max-w-md mx-auto">
                        Select your franchise to enter the bidding war.
                    </p>
                    <div className="mt-4">
                        <button
                            type="button"
                            onClick={() => {
                                setIsAdminLogin(prev => !prev);
                                setSelectedTeam(null);
                                setPassword('');
                                setError('');
                            }}
                            className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-white/5 hover:bg-white/10 border border-white/15 text-sm font-medium text-gray-300 hover:text-white transition-colors"
                        >
                            <Shield size={16} />
                            {isAdminLogin ? 'Back to Franchise Selection' : 'Admin Login'}
                        </button>
                    </div>
                </div>

                {sessionExpiredReason && !error && (
                    <div className="w-full max-w-md mb-6 p-3.5 bg-amber-500/15 border border-amber-500/30 rounded-xl text-amber-200 text-sm font-medium flex items-center justify-center gap-2">
                        <Clock size={16} className="shrink-0 text-amber-400" />
                        <span>Your session expired or ended. Please sign in again.</span>
                    </div>
                )}

                {/* Team Selector Component */}
                {!isAdminLogin && (
                    <div className="w-full mb-12">
                        <TeamSelector
                            teams={teams}
                            selectedTeam={selectedTeam}
                            loading={teamsLoading}
                            error={teamsError}
                            onSelect={(team) => {
                                setSelectedTeam(team);
                                setError('');
                                setPassword('');
                            }}
                        />
                    </div>
                )}

                {/* Login Form Section - Appears when team is selected or Admin Login is active */}
                <div className={`
                    w-full max-w-md transition-all duration-700 ease-in-out
                    ${(selectedTeam || isAdminLogin) ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-10 pointer-events-none h-0'}
                `}>
                    {(selectedTeam || isAdminLogin) && (
                        <form onSubmit={handleLogin} className="bg-white/5 backdrop-blur-xl border border-white/10 p-8 rounded-3xl shadow-2xl">
                            <div className="text-center mb-6">
                                <p className="text-gray-400 text-sm mb-1">Authenticating as</p>
                                <h3 className="text-2xl font-bold text-white">
                                    {isAdminLogin ? 'Administrator' : selectedTeam.name}
                                </h3>
                            </div>

                            <div className="space-y-4">
                                <div className="relative group">
                                    <Lock className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-500 group-focus-within:text-blue-400 transition-colors" size={20} />
                                    <input
                                        type="password"
                                        value={password}
                                        onChange={(e) => setPassword(e.target.value)}
                                        className="w-full bg-black/30 border border-white/10 rounded-xl px-12 py-4 text-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500/50 transition-all"
                                        placeholder={isAdminLogin ? 'Enter Admin Password' : 'Enter Team Password'}
                                        autoFocus
                                    />
                                </div>

                                {error && (
                                    <div className="p-3 bg-red-500/20 border border-red-500/30 rounded-lg text-red-200 text-sm text-center animate-shake">
                                        {error}
                                    </div>
                                )}

                                <button
                                    type="submit"
                                    disabled={!password || loading}
                                    className={`
                                        w-full py-4 rounded-xl font-bold text-lg flex items-center justify-center gap-2 transition-all
                                        ${password && !loading
                                            ? 'bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 text-white shadow-lg shadow-blue-500/25 transform hover:-translate-y-1'
                                            : 'bg-gray-800 text-gray-500 cursor-not-allowed'
                                        }
                                    `}
                                >
                                    {loading ? 'Authenticating...' : (isAdminLogin ? 'Enter Admin Console' : 'Enter Auction')}
                                    {!loading && <ArrowRight size={20} />}
                                </button>

                                <button
                                    type="button"
                                    onClick={() => {
                                        setSelectedTeam(null);
                                        setIsAdminLogin(false);
                                        setPassword('');
                                        setError('');
                                    }}
                                    className="w-full py-2 text-sm text-gray-500 hover:text-white transition-colors"
                                >
                                    Cancel Selection
                                </button>
                            </div>
                        </form>
                    )}
                </div>
            </div>
        </div>
    );
};

export default LoginPage;
