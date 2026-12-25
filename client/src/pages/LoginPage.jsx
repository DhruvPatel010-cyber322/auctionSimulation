import React, { useState } from 'react';
import { useNavigate, Navigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, Lock, Eye, EyeOff, Shield, Clock, AlertCircle, ArrowLeft } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import ArenaBrandMark from '../components/ArenaBrandMark';

const LoginPage = () => {
    const [isAdminLogin, setIsAdminLogin] = useState(false);
    const [password, setPassword] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(false);
    const navigate = useNavigate();
    const [searchParams] = useSearchParams();
    const sessionExpiredReason = searchParams.get('reason') === 'session_expired';
    const { login, user, loading: authLoading } = useAuth();

    const handleLogin = async (e) => {
        e.preventDefault();
        if (!isAdminLogin) return;
        if (!password) {
            setError('Enter the administrator password.');
            return;
        }

        setLoading(true);
        setError('');

        const res = await login('admin', password);
        if (res.success) {
            navigate('/admin');
        } else {
            setError(res.message || 'Invalid administrator password.');
        }
        setLoading(false);
    };

    if (!authLoading && user?.role === 'admin') {
        return <Navigate to="/admin" replace />;
    }

    return (
        <div
            className="min-h-[100dvh] bg-gradient-to-br from-slate-950 via-slate-900 to-slate-800 flex flex-col items-center justify-center px-4 py-6 overflow-y-auto"
            style={{
                paddingTop: 'max(1.25rem, env(safe-area-inset-top))',
                paddingBottom: 'max(1.25rem, env(safe-area-inset-bottom))'
            }}
        >
            <div className="w-full max-w-[410px] bg-white rounded-3xl shadow-2xl border border-slate-200/80 p-5 sm:p-7">
                {/* Branded Header */}
                <div className="flex flex-col items-center text-center mb-5">
                    <ArenaBrandMark size="md" theme="light" className="mb-2.5" />
                    <p className="text-xs sm:text-sm text-slate-500 font-medium">
                        {isAdminLogin ? 'Administrator Console Access' : 'The Battle for the Best XI'}
                    </p>
                </div>

                {sessionExpiredReason && !error && (
                    <div
                        role="status"
                        aria-live="polite"
                        className="mb-4 p-2.5 bg-amber-50 border border-amber-200 rounded-xl text-amber-800 text-xs font-semibold flex items-center gap-2"
                    >
                        <Clock size={15} className="shrink-0 text-amber-600" aria-hidden="true" />
                        <span>Your session expired. Please sign in again.</span>
                    </div>
                )}

                {!isAdminLogin ? (
                    <div className="space-y-4">
                        <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 text-center space-y-1.5">
                            <h1 className="text-base font-black text-slate-900">Team Owner Sign-In</h1>
                            <p className="text-xs text-slate-600 leading-relaxed">
                                Shared team passwords have been retired. Use your personal account (Google or username/password) to access your tournaments and franchises.
                            </p>
                        </div>

                        <button
                            type="button"
                            onClick={() => navigate('/email-login')}
                            className="w-full min-h-[46px] bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm rounded-xl shadow-md shadow-emerald-600/20 flex items-center justify-center gap-2 transition-colors"
                        >
                            <span>Continue to Sign In</span>
                            <ArrowRight size={17} aria-hidden="true" />
                        </button>

                        <div className="pt-2 border-t border-slate-100 text-center">
                            <button
                                type="button"
                                onClick={() => {
                                    setIsAdminLogin(true);
                                    setPassword('');
                                    setShowPassword(false);
                                    setError('');
                                }}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                            >
                                <Shield size={14} aria-hidden="true" />
                                Admin Login
                            </button>
                        </div>
                    </div>
                ) : (
                    <form onSubmit={handleLogin} noValidate className="space-y-3.5">
                        <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100">
                            <span className="inline-flex items-center gap-1.5 text-xs font-black text-slate-800 uppercase tracking-wider">
                                <Shield size={14} className="text-emerald-600" aria-hidden="true" />
                                Admin Sign-In
                            </span>
                            <button
                                type="button"
                                onClick={() => {
                                    setIsAdminLogin(false);
                                    setPassword('');
                                    setShowPassword(false);
                                    setError('');
                                }}
                                className="inline-flex items-center gap-1 text-xs font-bold text-slate-500 hover:text-slate-900"
                            >
                                <ArrowLeft size={13} aria-hidden="true" />
                                Back
                            </button>
                        </div>

                        <div className="space-y-1">
                            <label htmlFor="admin-password" className="text-[11px] font-bold text-slate-600 uppercase tracking-wider ml-0.5 block">
                                Administrator Password
                            </label>
                            <div className="relative">
                                <Lock className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" size={16} aria-hidden="true" />
                                <input
                                    id="admin-password"
                                    type={showPassword ? 'text' : 'password'}
                                    value={password}
                                    onChange={(e) => {
                                        setPassword(e.target.value);
                                        if (error) setError('');
                                    }}
                                    className="w-full min-h-[44px] pl-9 pr-11 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500 transition-all text-sm font-medium text-slate-900 placeholder:text-slate-400"
                                    placeholder="Enter admin password"
                                    autoComplete="current-password"
                                    autoFocus
                                />
                                <button
                                    type="button"
                                    onClick={() => setShowPassword((v) => !v)}
                                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                                    aria-pressed={showPassword}
                                    className="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center text-slate-500 hover:text-slate-800 hover:bg-slate-200/60 transition-colors"
                                >
                                    {showPassword ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
                                </button>
                            </div>
                        </div>

                        {error && (
                            <div
                                role="alert"
                                aria-live="assertive"
                                className="p-2.5 bg-red-50 border border-red-200 rounded-xl text-red-700 text-xs font-semibold flex items-start gap-2"
                            >
                                <AlertCircle size={15} className="shrink-0 mt-0.5 text-red-600" aria-hidden="true" />
                                <span className="flex-1">{error}</span>
                            </div>
                        )}

                        <button
                            type="submit"
                            disabled={!password || loading}
                            className="w-full min-h-[46px] py-2.5 rounded-xl font-bold text-sm flex items-center justify-center gap-2 transition-all bg-slate-900 hover:bg-slate-800 text-white shadow-md disabled:bg-slate-200 disabled:text-slate-400 disabled:shadow-none disabled:cursor-not-allowed"
                        >
                            <span>{loading ? 'Authenticating...' : 'Enter Admin Console'}</span>
                            {!loading && <ArrowRight size={17} aria-hidden="true" />}
                        </button>
                    </form>
                )}
            </div>
        </div>
    );
};

export default LoginPage;
