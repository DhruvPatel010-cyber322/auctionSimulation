import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import * as api from '../services/api';
import { clearStoredAuthSession, hydrateAuthUserFromJwt } from '../utils/jwt';
import { clearInFlightRequests } from '../utils/inFlightDedup';
import { clearLastSeasonHint, clearReturnTo, saveLastSeasonHint } from '../utils/seasonSession';

// Only persist essential auth fields — avoids bloating localStorage with
// large nested arrays (playersBought, squad data, etc.)
const slimUser = (userData) => {
    if (!userData) return null;
    const slim = { ...userData };
    delete slim.playersBought;
    delete slim.squad;
    delete slim.players;
    return slim;
};

const AuthContext = createContext();

// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = () => useContext(AuthContext);

export const AuthProvider = ({ children }) => {
    const [user, setUser] = useState(null);
    const [token, setToken] = useState(() => localStorage.getItem('token'));
    const [loading, setLoading] = useState(true);
    const [loadingMessage] = useState('Loading Auth...');
    const authEpochRef = useRef(0);
    const inFlightRestoreRef = useRef(new Map());

    // Reads token + user from localStorage, validates expiry via safe base64url decode,
    // and merges JWT context into the user state (or clears expired/corrupt state).
    const refreshUser = useCallback(() => {
        const storedToken = localStorage.getItem('token');
        const storedUser = localStorage.getItem('user');
        if (!storedToken || !storedUser) {
            authEpochRef.current += 1;
            clearStoredAuthSession();
            setUser(null);
            setToken(null);
            return false;
        }
        try {
            const parsedUser = JSON.parse(storedUser);
            const enrichedUser = hydrateAuthUserFromJwt(storedToken, parsedUser);
            if (!enrichedUser) {
                authEpochRef.current += 1;
                clearStoredAuthSession();
                setUser(null);
                setToken(null);
                return false;
            }
            if (enrichedUser.userId && enrichedUser.seasonId) {
                saveLastSeasonHint(enrichedUser.userId, {
                    seasonId: enrichedUser.seasonId,
                    tournamentId: enrichedUser.tournamentId
                });
            }
            setUser(enrichedUser);
            setToken(storedToken);
            return true;
        } catch (e) {
            console.error('Failed to refresh user context:', e);
            authEpochRef.current += 1;
            clearStoredAuthSession();
            setUser(null);
            setToken(null);
            return false;
        }
    }, []);

    useEffect(() => {
        const validateSession = () => {
            refreshUser();
            setLoading(false);
        };

        validateSession();

        const handleSessionExpired = () => {
            authEpochRef.current += 1;
            inFlightRestoreRef.current.clear();
            clearStoredAuthSession();
            setUser(null);
            setToken(null);
        };

        const handleStorageChange = (event) => {
            if (!event || event.key === 'token' || event.key === 'user' || event.key === null) {
                refreshUser();
            }
        };

        window.addEventListener('auth:session-expired', handleSessionExpired);
        window.addEventListener('storage', handleStorageChange);
        return () => {
            window.removeEventListener('auth:session-expired', handleSessionExpired);
            window.removeEventListener('storage', handleStorageChange);
        };
    }, [refreshUser]);

    const completeSessionLogin = useCallback((userData, authToken) => {
        if (!authToken || !userData) return false;
        authEpochRef.current += 1;
        inFlightRestoreRef.current.clear();
        const slimmed = slimUser(userData);
        localStorage.setItem('token', authToken);
        localStorage.setItem('user', JSON.stringify(slimmed));
        const enriched = hydrateAuthUserFromJwt(authToken, slimmed) || slimmed;
        if (enriched.userId && enriched.seasonId) {
            saveLastSeasonHint(enriched.userId, {
                seasonId: enriched.seasonId,
                tournamentId: enriched.tournamentId
            });
        }
        setUser(enriched);
        setToken(authToken);
        return true;
    }, []);

    const restoreSeasonSession = useCallback(async (hintSeasonId = null) => {
        const activeUserId = user?.userId || user?._id || null;
        if (!token || !activeUserId) {
            return { success: false, code: 'AUTH_REQUIRED', isUnauthorized: true };
        }

        const key = `${activeUserId}:${hintSeasonId || 'auto'}`;
        if (inFlightRestoreRef.current.has(key)) {
            return inFlightRestoreRef.current.get(key);
        }

        const startedEpoch = authEpochRef.current;
        const promise = (async () => {
            try {
                const data = await api.restoreSeasonSessionApi(hintSeasonId || null);
                if (startedEpoch !== authEpochRef.current) {
                    return { success: false, cancelled: true };
                }
                if (data?.success && data?.token && data?.team) {
                    completeSessionLogin(data.team, data.token);
                    return { success: true, team: data.team };
                }
                return {
                    success: false,
                    code: data?.code || 'SEASON_SELECTION_REQUIRED',
                    message: data?.message || 'Select a tournament and season to continue.'
                };
            } catch (err) {
                if (startedEpoch !== authEpochRef.current) {
                    return { success: false, cancelled: true };
                }
                const status = err?.response?.status ?? null;
                const respData = err?.response?.data || {};
                return {
                    success: false,
                    status,
                    code: respData.code || (status === 403 ? 'SEASON_UNAUTHORIZED' : status === 404 ? 'SEASON_NOT_FOUND' : 'SEASON_RESTORE_ERROR'),
                    seasonId: respData.seasonId || null,
                    parentTournamentId: respData.parentTournamentId || null,
                    isUnauthorized: status === 401,
                    message: respData.message || 'Unable to verify your active season right now.'
                };
            } finally {
                inFlightRestoreRef.current.delete(key);
            }
        })();

        inFlightRestoreRef.current.set(key, promise);
        return promise;
    }, [token, user?.userId, user?._id, completeSessionLogin]);


    const login = useCallback(async (teamCode, password, firebaseToken) => {
        try {
            const data = await api.login(teamCode, password, firebaseToken);
            if (data.success) {
                const userData = data.team;
                completeSessionLogin(userData, data.token);
                // Never persist the Firebase token — it's short-lived and should stay in memory
                return { success: true };
            }
            return { success: false, message: data.message };
        } catch (error) {
            return { success: false, message: error.response?.data?.message || 'Login failed' };
        }
    }, [completeSessionLogin]);

    const logout = useCallback(async () => {
        const currentUserId = user?.userId || user?._id || null;
        authEpochRef.current += 1;
        inFlightRestoreRef.current.clear();
        try {
            const teamIdentifier = user?.code || user?.teamCode;
            if (teamIdentifier && token) await api.logout(teamIdentifier);
        } catch (e) {
            console.error("Logout error", e);
        }
        clearInFlightRequests();
        clearLastSeasonHint(currentUserId);
        clearReturnTo();
        try {
            sessionStorage.removeItem('admin_selected_parent_id');
            sessionStorage.removeItem('admin_selected_season_id');
        } catch {
            // ignore storage errors
        }
        setUser(null);
        setToken(null);
        clearStoredAuthSession();
        // socket disconnect handled by SocketContext reacting to token change or unmounting
    }, [user?.userId, user?._id, user?.code, user?.teamCode, token]);

    const value = useMemo(() => ({
        user,
        token,
        login,
        logout,
        refreshUser,
        completeSessionLogin,
        restoreSeasonSession,
        loading,
        isAuthenticated: Boolean(user && token)
    }), [user, token, login, logout, refreshUser, completeSessionLogin, restoreSeasonSession, loading]);

    return (
        <AuthContext.Provider value={value}>
            {loading ? (
                <div className="min-h-screen bg-gray-900 flex flex-col items-center justify-center text-white">
                    <div className="w-12 h-12 border-4 border-blue-600 border-t-transparent flex items-center justify-center rounded-full animate-spin mb-4"></div>
                    <div className="text-gray-400 font-medium animate-pulse">{loadingMessage}</div>
                </div>
            ) : children}
        </AuthContext.Provider>
    );
};
