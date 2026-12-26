import React, { useState, useEffect, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import {
    UserCircle,
    KeyRound,
    ShieldCheck,
    Mail,
    Save,
    Lock,
    Eye,
    EyeOff,
    CheckCircle,
    ArrowLeft,
    LogOut
} from 'lucide-react';
import { API_BASE_URL } from '../config';
import { InlineFieldError, PageErrorState } from '../components/FormFeedback';
import { sanitizeInternalReturnPath } from '../utils/seasonSession';
import notify from '../utils/notify';

function resolveProfileBackDestination(fromPath, user) {
    const role = String(user?.role || 'user').toLowerCase();
    const fallback = user?.seasonId ? '/dashboard' : (role === 'admin' ? '/admin' : '/main-menu');

    if (typeof fromPath === 'string') {
        const trimmed = fromPath.trim();
        if (trimmed && trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('\\')) {
            const pathOnly = trimmed.split('?')[0].split('#')[0].toLowerCase();
            if (pathOnly === '/main-menu') return '/main-menu';
            if (pathOnly === '/tournaments' || /^\/tournaments\/[^/]+\/seasons\/?$/.test(pathOnly)) return trimmed;
            if (/^\/(tournaments|seasons)\/[^/]+\/teams\/?$/.test(pathOnly)) return trimmed;
            if (pathOnly !== '/profile') {
                const safe = sanitizeInternalReturnPath(trimmed, { fallback: '', role });
                if (safe) return safe;
            }
        }
    }
    return fallback;
}

const ProfilePage = () => {
    const { user, token, logout } = useAuth();
    const navigate = useNavigate();
    const location = useLocation();
    const [currentPassword, setCurrentPassword] = useState('');
    const [password, setPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [hasPassword, setHasPassword] = useState(false);
    const [profileEmail, setProfileEmail] = useState('');
    const [profileUsername, setProfileUsername] = useState('');
    const [profileName, setProfileName] = useState('');
    const [loading, setLoading] = useState(false);
    const [checkingStatus, setCheckingStatus] = useState(true);
    const [statusError, setStatusError] = useState('');
    const [fieldErrors, setFieldErrors] = useState({});
    const [message, setMessage] = useState('');
    const [error, setError] = useState('');

    const backDestination = useMemo(
        () => resolveProfileBackDestination(location.state?.from, user),
        [location.state?.from, user]
    );
    const backLabel = useMemo(() => {
        if (backDestination === '/main-menu') return 'Back to Main Menu';
        if (backDestination.startsWith('/admin')) return 'Back to Admin';
        if (backDestination.startsWith('/tournaments')) return 'Back to Tournaments';
        return 'Back';
    }, [backDestination]);

    const handleLogout = async () => {
        await logout();
        navigate('/email-login', { replace: true });
    };

    // On mount, fetch profile info (email, username, hasPassword) from DB
    const fetchProfileStatus = React.useCallback(async () => {
        if (!token) {
            setCheckingStatus(false);
            setStatusError('Please sign in again to view your profile details.');
            return;
        }
        setCheckingStatus(true);
        setStatusError('');
        try {
            const res = await fetch(`${API_BASE_URL}/api/v2/auth/profile-status`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            const data = await res.json().catch(() => null);
            if (res.ok && data) {
                setHasPassword(Boolean(data.hasPassword));
                setProfileEmail(data.email || '');
                setProfileUsername(data.username || '');
                setProfileName(data.name || '');
            } else {
                setStatusError(data?.message || 'Unable to load your profile status. Please retry.');
            }
        } catch (err) {
            console.error('Failed to fetch profile status', err);
            setStatusError('Network error while loading profile details. Please retry.');
        } finally {
            setCheckingStatus(false);
        }
    }, [token]);

    useEffect(() => {
        fetchProfileStatus();
    }, [fetchProfileStatus]);

    const handleSetPassword = async (e) => {
        e.preventDefault();
        setMessage('');
        setError('');
        const nextErrors = {};
        if (hasPassword && !currentPassword) {
            nextErrors.currentPassword = 'Enter your current password.';
        }
        if (password.length < 6) {
            nextErrors.password = 'Password must be at least 6 characters long.';
        }
        if (password !== confirmPassword) {
            nextErrors.confirmPassword = 'Passwords do not match.';
        }
        if (Object.keys(nextErrors).length > 0) {
            setFieldErrors(nextErrors);
            setError('Please fix the highlighted fields.');
            return;
        }
        setFieldErrors({});

        setLoading(true);
        try {
            const body = { password };
            // If already has a password, require current password for verification
            if (hasPassword && currentPassword) {
                body.currentPassword = currentPassword;
            }

            const res = await fetch(`${API_BASE_URL}/api/v2/auth/set-password`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify(body)
            });

            const data = await res.json().catch(() => ({}));
            if (res.ok) {
                const successMsg = hasPassword
                    ? 'Password changed successfully!'
                    : 'Password set! You can now log in with your username and password.';
                setMessage(successMsg);
                notify.success(successMsg);
                setPassword('');
                setConfirmPassword('');
                setCurrentPassword('');
                setHasPassword(true);
            } else {
                if (data?.fieldErrors) setFieldErrors(data.fieldErrors);
                setError(data?.message || 'Failed to update password.');
            }
        } catch (err) {
            console.error(err);
            setError('Network error while updating the password. Please try again.');
        } finally {
            setLoading(false);
        }
    };

    // Determine display values from DB (fetched via profile-status)
    const displayEmail = profileEmail || user?.email || (checkingStatus ? 'Loading...' : 'Unavailable');
    const displayUsername = profileUsername || user?.username || null;
    const displayName = profileName || user?.name || null;

    return (
        <div className="max-w-3xl mx-auto space-y-5 sm:space-y-6">
            <div className="flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-3 min-w-0">
                    <button
                        type="button"
                        onClick={() => navigate(backDestination)}
                        aria-label={backLabel}
                        className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] rounded-xl bg-white border border-gray-200 text-gray-700 hover:bg-gray-50 hover:border-gray-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 text-xs sm:text-sm font-bold shadow-sm transition-colors shrink-0"
                    >
                        <ArrowLeft size={16} aria-hidden="true" />
                        <span>{backLabel}</span>
                    </button>
                </div>

                <button
                    type="button"
                    onClick={handleLogout}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] rounded-xl bg-white border border-red-200 text-red-600 hover:bg-red-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400/60 text-xs sm:text-sm font-bold transition-colors shrink-0"
                >
                    <LogOut size={15} aria-hidden="true" />
                    <span>Logout</span>
                </button>
            </div>

            <h1 className="text-2xl sm:text-3xl font-black text-gray-900 flex items-center gap-2.5">
                <UserCircle className="text-blue-600 shrink-0" size={30} aria-hidden="true" />
                <span>Your Profile</span>
            </h1>

            <div className="bg-white rounded-2xl shadow-sm border border-gray-200 overflow-hidden">
                <div className="p-6 md:p-8 space-y-8">
                    {statusError && (
                        <PageErrorState
                            title="Profile status error"
                            message={statusError}
                            onRetry={fetchProfileStatus}
                            retrying={checkingStatus}
                        />
                    )}

                    {/* Account Info */}
                    <div>
                        <h2 className="text-xl font-bold text-gray-900 mb-4 border-b border-gray-100 pb-2">Account Details</h2>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div className="bg-gray-50 p-4 rounded-xl space-y-1 border border-gray-100">
                                <span className="text-xs font-bold text-gray-400 uppercase tracking-wider flex items-center gap-1">
                                    <Mail size={12} /> Email Address
                                </span>
                                <p className="text-gray-900 font-semibold break-all">{displayEmail}</p>
                                <p className="text-[10px] text-gray-400">Linked from Google — cannot be changed</p>
                            </div>

                            <div className="bg-gray-50 p-4 rounded-xl space-y-1 border border-gray-100">
                                <span className="text-xs font-bold text-gray-400 uppercase tracking-wider flex items-center gap-1">
                                    <UserCircle size={12} /> Username
                                </span>
                                {displayUsername ? (
                                    <>
                                        <p className="text-gray-900 font-semibold">{displayUsername}</p>
                                        <p className="text-[10px] text-gray-400 flex items-center gap-1">
                                            <Lock size={10} /> Username is locked and cannot be changed
                                        </p>
                                    </>
                                ) : (
                                    <p className="text-amber-600 font-semibold text-sm">Not set — choose a username when joining a tournament</p>
                                )}
                            </div>
                        </div>
                        {displayName && (
                            <p className="mt-3 text-xs text-gray-500">
                                Display Name: <strong className="text-gray-800">{displayName}</strong>
                            </p>
                        )}

                        {/* Password status badge */}
                        {!checkingStatus && (
                            <div className={`mt-4 flex items-center gap-2 text-sm font-semibold px-3 py-2 rounded-lg w-fit ${hasPassword ? 'bg-green-50 text-green-700 border border-green-200' : 'bg-amber-50 text-amber-700 border border-amber-200'}`}>
                                {hasPassword
                                    ? <><CheckCircle size={16} /> Password Login Enabled</>
                                    : <><Lock size={16} /> No password set — Google login only</>
                                }
                            </div>
                        )}
                    </div>

                    {/* Password Section */}
                    <div>
                        <h2 className="text-xl font-bold text-gray-900 mb-1 border-b border-gray-100 pb-2 flex items-center gap-2">
                            <KeyRound className="text-blue-500" size={20} />
                            {hasPassword ? 'Change Password' : 'Set a Password'}
                        </h2>
                        <p className="text-sm text-gray-400 mb-5">
                            {hasPassword
                                ? 'Update your password. You\'ll still be able to sign in with Google.'
                                : 'Set a password to log in using your username or email without Google.'}
                        </p>

                        <form onSubmit={handleSetPassword} className="max-w-md space-y-4">
                            {message && (
                                <div className="p-4 bg-green-50 text-green-700 rounded-xl border border-green-200 text-sm font-medium flex items-center gap-2">
                                    <ShieldCheck size={18} /> {message}
                                </div>
                            )}
                            {error && (
                                <div className="p-4 bg-red-50 text-red-600 rounded-xl border border-red-200 text-sm font-medium">
                                    {error}
                                </div>
                            )}

                            {hasPassword && (
                                <div className="space-y-1">
                                    <label htmlFor="profile-current-password" className="text-xs font-bold text-gray-600 uppercase">Current Password</label>
                                    <input
                                        id="profile-current-password"
                                        type="password"
                                        autoComplete="current-password"
                                        value={currentPassword}
                                        onChange={(e) => {
                                            setCurrentPassword(e.target.value);
                                            if (fieldErrors.currentPassword) setFieldErrors((p) => ({ ...p, currentPassword: '' }));
                                        }}
                                        className="w-full px-4 py-3 bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 transition-all font-medium"
                                        placeholder="Enter current password"
                                    />
                                    <InlineFieldError message={fieldErrors.currentPassword} />
                                </div>
                            )}

                            <div className="space-y-1">
                                <label htmlFor="profile-new-password" className="text-xs font-bold text-gray-600 uppercase">New Password</label>
                                <div className="relative">
                                    <input
                                        id="profile-new-password"
                                        type={showPassword ? 'text' : 'password'}
                                        autoComplete="new-password"
                                        value={password}
                                        onChange={(e) => {
                                            setPassword(e.target.value);
                                            if (fieldErrors.password) setFieldErrors((p) => ({ ...p, password: '' }));
                                        }}
                                        className="w-full px-4 py-3 pr-12 bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 transition-all font-medium"
                                        placeholder="Minimum 6 characters"
                                        required
                                    />
                                    <button
                                        type="button"
                                        onClick={() => setShowPassword(v => !v)}
                                        aria-label={showPassword ? 'Hide new password' : 'Show new password'}
                                        aria-pressed={showPassword}
                                        className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded-lg p-1"
                                    >
                                        {showPassword ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
                                    </button>
                                </div>
                                <InlineFieldError message={fieldErrors.password} />
                            </div>

                            <div className="space-y-1">
                                <label htmlFor="profile-confirm-password" className="text-xs font-bold text-gray-600 uppercase">Confirm Password</label>
                                <input
                                    id="profile-confirm-password"
                                    type="password"
                                    autoComplete="new-password"
                                    value={confirmPassword}
                                    onChange={(e) => {
                                        setConfirmPassword(e.target.value);
                                        if (fieldErrors.confirmPassword) setFieldErrors((p) => ({ ...p, confirmPassword: '' }));
                                    }}
                                    className="w-full px-4 py-3 bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 transition-all font-medium"
                                    placeholder="Must match password"
                                    required
                                />
                                <InlineFieldError message={fieldErrors.confirmPassword} />
                            </div>

                            <button
                                type="submit"
                                disabled={loading || !password || !confirmPassword}
                                className="w-full py-3 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-bold flex items-center justify-center gap-2 shadow-lg shadow-blue-500/30 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                                {loading ? 'Saving...' : (hasPassword ? 'Change Password' : 'Set Password')}
                                {!loading && <Save size={18} />}
                            </button>
                        </form>
                    </div>
                </div>
            </div>
        </div>
    );
};

export default ProfilePage;
