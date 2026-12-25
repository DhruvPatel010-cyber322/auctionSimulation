import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { signInWithPopup, signInWithRedirect, getRedirectResult } from 'firebase/auth';
import { auth, createGoogleAuthProvider, firebasePersistenceReady } from '../firebase';
import {
    Mail,
    Lock,
    Eye,
    EyeOff,
    ArrowRight,
    Clock,
    AlertCircle,
    CheckCircle2,
    Loader2,
    RefreshCw,
    XCircle,
    Shield
} from 'lucide-react';
import api from '../services/api';
import { useAuth } from '../context/AuthContext';
import ArenaBrandMark from '../components/ArenaBrandMark';
import {
    extractApiError,
    mapFirebaseAuthError,
    resolvePostAuthDestination
} from '../utils/errorHandling';
import { sanitizeInternalReturnPath } from '../utils/seasonSession';
import { InlineFieldError } from '../components/FormFeedback';

const REDIRECT_PENDING_KEY = 'auction_google_redirect_pending';
const REDIRECT_TTL_MS = 3 * 60 * 1000;
let sharedRedirectCheckPromise = null;

const GOOGLE_STAGES = {
    OPENING: 'Opening Google sign-in...',
    VERIFYING_GOOGLE: 'Verifying your Google account...',
    CONFIRMING_IDENTITY: 'Confirming your identity...',
    CONNECTING_SERVER: 'Connecting to the application server...',
    ESTABLISHING_SESSION: 'Establishing your session...',
    SUCCESS: 'Sign-in successful.'
};

function isStandalonePwa() {
    if (typeof window === 'undefined') return false;
    return Boolean(
        window.matchMedia?.('(display-mode: standalone)')?.matches ||
        window.navigator?.standalone === true
    );
}

const EmailLoginPage = () => {
    const navigate = useNavigate();
    const location = useLocation();
    const { user, loading: authLoading, isAuthenticated, completeSessionLogin } = useAuth();
    const [searchParams] = useSearchParams();
    const sessionExpiredReason = searchParams.get('reason') === 'session_expired';

    const fromState = location.state?.from;
    const rawReturnTo = searchParams.get('returnTo');
    const safeReturnToParam = sanitizeInternalReturnPath(rawReturnTo, { fallback: '', role: 'admin' });
    const fromPath = fromState?.pathname
        ? `${fromState.pathname}${fromState.search || ''}`
        : (safeReturnToParam || null);

    const [identifier, setIdentifier] = useState('');
    const [password, setPassword] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [fieldErrors, setFieldErrors] = useState({});
    const [error, setError] = useState('');
    const [authStage, setAuthStage] = useState('');
    const [suggestRedirectRetry, setSuggestRedirectRetry] = useState(false);
    const [loading, setLoading] = useState(false);

    const cancelledRef = useRef(false);

    const completeBackendGoogleExchange = useCallback(
        async (fbUser) => {
            if (!fbUser) {
                setError('Google verification did not return an account. Please try again.');
                setAuthStage('');
                return;
            }

            try {
                setAuthStage(GOOGLE_STAGES.CONFIRMING_IDENTITY);
                const firebaseToken = await fbUser.getIdToken(true);
                if (cancelledRef.current) return;

                setAuthStage(GOOGLE_STAGES.CONNECTING_SERVER);
                const response = await api.post(
                    '/api/v2/auth/login',
                    { firebaseToken },
                    { headers: { Authorization: `Bearer ${firebaseToken}` } }
                );
                if (cancelledRef.current) return;

                const data = response?.data;
                if (!data?.success || !data?.token || !data?.user) {
                    setAuthStage('');
                    setError(
                        data?.message ||
                        'Your Google account was verified, but the application could not create your session. Please retry.'
                    );
                    return;
                }

                setAuthStage(GOOGLE_STAGES.ESTABLISHING_SESSION);
                const persisted = completeSessionLogin(data.user, data.token);
                if (!persisted) {
                    setAuthStage('');
                    setError(
                        'Your Google account was verified, but session storage is unavailable in this browser. Enable storage/cookies and retry.'
                    );
                    return;
                }

                setAuthStage(GOOGLE_STAGES.SUCCESS);
                const destination = resolvePostAuthDestination({ user: data.user, fromPath });
                navigate(destination, { replace: true });
            } catch (err) {
                if (cancelledRef.current) return;
                setAuthStage('');
                const parsed = extractApiError(
                    err,
                    'Your Google account was verified, but server authentication failed. Please retry.'
                );
                if (parsed.isTimeout) {
                    setError(
                        'Your Google account succeeded, but the server connection timed out while waking up. Wait a moment and tap Retry.'
                    );
                } else if (parsed.isServerUnavailable) {
                    setError(
                        'Your Google account succeeded, but the application server is temporarily unavailable. Please retry shortly.'
                    );
                } else if (parsed.isOffline || parsed.isNetworkError) {
                    setError(
                        'Your Google account succeeded, but we could not reach the application server. Check your connection and retry.'
                    );
                } else if (parsed.isConflict) {
                    setError(parsed.message || 'Account conflict detected while linking your Google account.');
                } else if (parsed.isUnauthorized) {
                    setError(
                        parsed.message ||
                        'Google token verification failed on the server (invalid or expired token). Please sign in again.'
                    );
                } else {
                    setError(parsed.message);
                }
            }
        },
        [completeSessionLogin, fromPath, navigate]
    );

    // Handle Firebase Redirect Return cleanly on mount (StrictMode-safe single check)
    useEffect(() => {
        let active = true;

        const runSingleRedirectCheck = async () => {
            const rawPending = typeof window !== 'undefined' ? window.sessionStorage?.getItem(REDIRECT_PENDING_KEY) : null;
            const pendingTs = rawPending ? Number(rawPending) : 0;
            const hasFreshPendingRedirect = pendingTs > 0 && Date.now() - pendingTs < REDIRECT_TTL_MS;

            if (!hasFreshPendingRedirect && rawPending && typeof window !== 'undefined') {
                window.sessionStorage?.removeItem(REDIRECT_PENDING_KEY);
            }

            await firebasePersistenceReady;
            const redirectRes = await getRedirectResult(auth);
            if (typeof window !== 'undefined') {
                window.sessionStorage?.removeItem(REDIRECT_PENDING_KEY);
            }
            return { redirectRes, hasFreshPendingRedirect };
        };

        const finishRedirectSignIn = async () => {
            try {
                if (!sharedRedirectCheckPromise) {
                    sharedRedirectCheckPromise = runSingleRedirectCheck().finally(() => {
                        sharedRedirectCheckPromise = null;
                    });
                }
                const { redirectRes, hasFreshPendingRedirect } = await sharedRedirectCheckPromise;
                if (!active) return;

                if (redirectRes?.user) {
                    cancelledRef.current = false;
                    setLoading(true);
                    setError('');
                    setSuggestRedirectRetry(false);
                    setAuthStage(GOOGLE_STAGES.VERIFYING_GOOGLE);
                    await completeBackendGoogleExchange(redirectRes.user);
                    return;
                }

                if (hasFreshPendingRedirect && auth.currentUser) {
                    cancelledRef.current = false;
                    setLoading(true);
                    setError('');
                    setSuggestRedirectRetry(false);
                    setAuthStage(GOOGLE_STAGES.VERIFYING_GOOGLE);
                    await completeBackendGoogleExchange(auth.currentUser);
                } else if (hasFreshPendingRedirect) {
                    setError(
                        'Google sign-in returned without completing verification in this mobile browser. Ensure cookies/storage are enabled and retry.'
                    );
                }
            } catch (err) {
                if (!active) return;
                if (typeof window !== 'undefined') {
                    window.sessionStorage?.removeItem(REDIRECT_PENDING_KEY);
                }
                const mapped = mapFirebaseAuthError(err);
                setError(mapped.message);
                setSuggestRedirectRetry(mapped.suggestRedirect);
            } finally {
                if (active) {
                    setLoading(false);
                }
            }
        };

        finishRedirectSignIn();
        return () => {
            active = false;
            cancelledRef.current = true;
        };
    }, [completeBackendGoogleExchange]);

    if (!authLoading && isAuthenticated && user) {
        return <Navigate to={resolvePostAuthDestination({ user, fromPath })} replace />;
    }

    const startGoogleRedirectFlow = async () => {
        cancelledRef.current = false;
        setError('');
        setSuggestRedirectRetry(false);
        setLoading(true);
        setAuthStage(GOOGLE_STAGES.OPENING);

        try {
            await firebasePersistenceReady;
            if (typeof window !== 'undefined' && window.sessionStorage) {
                window.sessionStorage.setItem(REDIRECT_PENDING_KEY, String(Date.now()));
            }
            setAuthStage(GOOGLE_STAGES.VERIFYING_GOOGLE);
            await signInWithRedirect(auth, createGoogleAuthProvider());
        } catch (err) {
            if (typeof window !== 'undefined') {
                window.sessionStorage?.removeItem(REDIRECT_PENDING_KEY);
            }
            const mapped = mapFirebaseAuthError(err);
            setError(mapped.message);
            setAuthStage('');
            setLoading(false);
        }
    };

    const handleGoogleLogin = async () => {
        cancelledRef.current = false;
        setError('');
        setFieldErrors({});
        setSuggestRedirectRetry(false);

        if (isStandalonePwa()) {
            await startGoogleRedirectFlow();
            return;
        }

        setLoading(true);
        setAuthStage(GOOGLE_STAGES.OPENING);

        try {
            const provider = createGoogleAuthProvider();
            const result = await signInWithPopup(auth, provider);
            if (cancelledRef.current) return;

            setAuthStage(GOOGLE_STAGES.VERIFYING_GOOGLE);
            await completeBackendGoogleExchange(result.user);
        } catch (err) {
            if (cancelledRef.current) return;
            const mapped = mapFirebaseAuthError(err);

            if (err?.code === 'auth/popup-blocked' || err?.code === 'auth/operation-not-supported-in-this-environment') {
                setAuthStage('Popup blocked on this device — switching to Google redirect sign-in...');
                await startGoogleRedirectFlow();
                return;
            }

            setError(mapped.message);
            setSuggestRedirectRetry(mapped.suggestRedirect);
            setAuthStage('');
        } finally {
            if (!cancelledRef.current) {
                setLoading(false);
            }
        }
    };

    const handleCancelAuth = () => {
        cancelledRef.current = true;
        if (typeof window !== 'undefined') {
            window.sessionStorage?.removeItem(REDIRECT_PENDING_KEY);
        }
        setLoading(false);
        setAuthStage('');
        setError('Authentication cancelled. You can retry with Google or sign in with your password.');
    };

    const handleLocalLogin = async (e) => {
        e.preventDefault();
        const trimmedIdentifier = identifier.trim();
        const nextFieldErrors = {};
        if (!trimmedIdentifier) {
            nextFieldErrors.identifier = 'Enter your username or email address.';
        } else if (trimmedIdentifier.includes('@') && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedIdentifier)) {
            nextFieldErrors.identifier = 'Enter a valid email address.';
        }
        if (!password) {
            nextFieldErrors.password = 'Enter your password.';
        }

        if (Object.keys(nextFieldErrors).length > 0) {
            setFieldErrors(nextFieldErrors);
            setError('Please correct the highlighted fields below.');
            return;
        }

        setFieldErrors({});
        setError('');
        setSuggestRedirectRetry(false);
        setAuthStage(GOOGLE_STAGES.CONNECTING_SERVER);
        setLoading(true);

        try {
            const response = await api.post('/api/v2/auth/login-local', {
                username: trimmedIdentifier,
                password
            });
            const data = response.data;

            if (data.success && data.token && data.user) {
                setAuthStage(GOOGLE_STAGES.ESTABLISHING_SESSION);
                completeSessionLogin(data.user, data.token);
                setAuthStage(GOOGLE_STAGES.SUCCESS);
                navigate(resolvePostAuthDestination({ user: data.user, fromPath }), { replace: true });
            } else {
                setAuthStage('');
                setError(data?.message || 'Unable to sign in. Please verify your credentials.');
            }
        } catch (err) {
            setAuthStage('');
            const parsed = extractApiError(err, 'Invalid username or password.');
            if (Object.keys(parsed.fieldErrors).length > 0) {
                setFieldErrors(parsed.fieldErrors);
            }
            setError(parsed.message);
        } finally {
            setLoading(false);
        }
    };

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
                        Sign in to manage your franchise &amp; auctions
                    </p>
                </div>

                {sessionExpiredReason && !error && !authStage && (
                    <div
                        role="status"
                        aria-live="polite"
                        className="mb-4 p-2.5 bg-amber-50 border border-amber-200 rounded-xl text-amber-800 text-xs font-semibold flex items-center gap-2"
                    >
                        <Clock size={15} className="shrink-0 text-amber-600" aria-hidden="true" />
                        <span>Your session expired. Please sign in again.</span>
                    </div>
                )}

                {authStage && (
                    <div
                        role="status"
                        aria-live="polite"
                        className="mb-4 p-2.5 bg-emerald-50 border border-emerald-200 rounded-xl text-emerald-900 text-xs font-semibold flex items-center justify-between gap-2"
                    >
                        <div className="flex items-center gap-2 min-w-0">
                            {authStage === GOOGLE_STAGES.SUCCESS ? (
                                <CheckCircle2 size={15} className="shrink-0 text-emerald-600" aria-hidden="true" />
                            ) : (
                                <Loader2 size={15} className="shrink-0 animate-spin text-emerald-600" aria-hidden="true" />
                            )}
                            <span className="truncate">{authStage}</span>
                        </div>
                        {loading && authStage !== GOOGLE_STAGES.SUCCESS && (
                            <button
                                type="button"
                                onClick={handleCancelAuth}
                                className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 hover:text-emerald-950 shrink-0"
                            >
                                <XCircle size={13} aria-hidden="true" />
                                Cancel
                            </button>
                        )}
                    </div>
                )}

                {/* Google Sign-In */}
                <button
                    type="button"
                    onClick={handleGoogleLogin}
                    disabled={loading}
                    className="w-full min-h-[46px] px-4 py-2.5 bg-white border border-slate-300 hover:border-slate-400 hover:bg-slate-50 text-slate-800 rounded-xl font-bold text-sm shadow-sm transition-all flex items-center justify-center gap-2.5 disabled:opacity-60"
                >
                    <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                        <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
                        <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
                        <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/>
                        <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>
                    </svg>
                    Continue with Google
                </button>

                {suggestRedirectRetry && !loading && (
                    <button
                        type="button"
                        onClick={startGoogleRedirectFlow}
                        className="w-full mt-2 py-2 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors"
                    >
                        <RefreshCw size={13} aria-hidden="true" />
                        Use Redirect Sign-In Instead
                    </button>
                )}

                <div className="relative flex items-center my-4">
                    <div className="flex-grow border-t border-slate-200" />
                    <span className="flex-shrink mx-3 text-slate-400 text-[10px] font-bold uppercase tracking-widest">
                        or sign in with password
                    </span>
                    <div className="flex-grow border-t border-slate-200" />
                </div>

                {/* Local Login Form */}
                <form onSubmit={handleLocalLogin} noValidate className="space-y-3.5">
                    <div className="space-y-1">
                        <label htmlFor="login-identifier" className="text-[11px] font-bold text-slate-600 uppercase tracking-wider ml-0.5 block">
                            Username or Email
                        </label>
                        <div className="relative">
                            <Mail className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" size={16} aria-hidden="true" />
                            <input
                                id="login-identifier"
                                type="text"
                                value={identifier}
                                onChange={(e) => {
                                    setIdentifier(e.target.value);
                                    if (fieldErrors.identifier) {
                                        setFieldErrors((prev) => ({ ...prev, identifier: '' }));
                                    }
                                }}
                                aria-invalid={Boolean(fieldErrors.identifier)}
                                className="w-full min-h-[44px] pl-9 pr-3.5 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500 transition-all text-sm font-medium text-slate-900 placeholder:text-slate-400"
                                placeholder="username or email@gmail.com"
                                autoComplete="username"
                                required
                            />
                        </div>
                        <InlineFieldError message={fieldErrors.identifier} />
                    </div>

                    <div className="space-y-1">
                        <label htmlFor="login-password" className="text-[11px] font-bold text-slate-600 uppercase tracking-wider ml-0.5 block">
                            Password
                        </label>
                        <div className="relative">
                            <Lock className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" size={16} aria-hidden="true" />
                            <input
                                id="login-password"
                                type={showPassword ? 'text' : 'password'}
                                value={password}
                                onChange={(e) => {
                                    setPassword(e.target.value);
                                    if (fieldErrors.password) {
                                        setFieldErrors((prev) => ({ ...prev, password: '' }));
                                    }
                                }}
                                aria-invalid={Boolean(fieldErrors.password)}
                                className="w-full min-h-[44px] pl-9 pr-11 py-2.5 bg-slate-50 border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500 transition-all text-sm font-medium text-slate-900 placeholder:text-slate-400"
                                placeholder="Enter password"
                                autoComplete="current-password"
                                required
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
                        <InlineFieldError message={fieldErrors.password} />
                    </div>

                    {error && (
                        <div
                            role="alert"
                            aria-live="assertive"
                            className="p-2.5 bg-red-50 text-red-700 text-xs font-semibold rounded-xl border border-red-200 flex items-start gap-2"
                        >
                            <AlertCircle size={15} className="shrink-0 mt-0.5 text-red-600" aria-hidden="true" />
                            <span className="flex-1">{error}</span>
                        </div>
                    )}

                    <button
                        type="submit"
                        disabled={loading}
                        className="w-full min-h-[46px] py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl font-bold text-sm shadow-md shadow-emerald-600/20 transition-all flex items-center justify-center gap-2 group disabled:opacity-60"
                    >
                        {loading ? 'Signing In...' : 'Sign In'}
                        {!loading && <ArrowRight size={17} className="group-hover:translate-x-0.5 transition-transform" aria-hidden="true" />}
                    </button>
                </form>

                {/* Clear first-time Google & password setup guidance */}
                <div className="mt-4 pt-3.5 border-t border-slate-100 space-y-2 text-center">
                    <p className="text-[11px] leading-relaxed text-slate-500">
                        <strong className="text-slate-700">New here?</strong> Sign in with Google once to create your account and username, then optionally set a password in <strong>Profile</strong> for username login.
                    </p>
                    <button
                        type="button"
                        onClick={() => navigate('/login')}
                        className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-500 hover:text-slate-900 transition-colors"
                    >
                        <Shield size={12} aria-hidden="true" />
                        Admin Sign-In
                    </button>
                </div>
            </div>
        </div>
    );
};

export default EmailLoginPage;
