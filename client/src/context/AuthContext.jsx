import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import * as api from '../services/api';
import { clearStoredAuthSession, hydrateAuthUserFromJwt } from '../utils/jwt';
import { clearInFlightRequests } from '../utils/inFlightDedup';

// Only persist essential auth fields — avoids bloating localStorage with
// large nested arrays (playersBought, squad data, etc.)
const slimUser = (userData) => {
    if (!userData) return null;
    const { playersBought, squad, players, ...slim } = userData;
    return slim;
};

const AuthContext = createContext();

export const useAuth = () => useContext(AuthContext);

export const AuthProvider = ({ children }) => {
    const [user, setUser] = useState(null);
    const [token, setToken] = useState(() => localStorage.getItem('token'));
    const [loading, setLoading] = useState(true);
    const [loadingMessage] = useState('Loading Auth...');

    // Reads token + user from localStorage, validates expiry via safe base64url decode,
    // and merges JWT context into the user state (or clears expired/corrupt state).
    const refreshUser = useCallback(() => {
        const storedToken = localStorage.getItem('token');
        const storedUser = localStorage.getItem('user');
        if (!storedToken || !storedUser) {
            clearStoredAuthSession();
            setUser(null);
            setToken(null);
            return false;
        }
        try {
            const parsedUser = JSON.parse(storedUser);
            const enrichedUser = hydrateAuthUserFromJwt(storedToken, parsedUser);
            if (!enrichedUser) {
                clearStoredAuthSession();
                setUser(null);
                setToken(null);
                return false;
            }
            setUser(enrichedUser);
            setToken(storedToken);
            return true;
        } catch (e) {
            console.error('Failed to refresh user context:', e);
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
        const slimmed = slimUser(userData);
        localStorage.setItem('token', authToken);
        localStorage.setItem('user', JSON.stringify(slimmed));
        const enriched = hydrateAuthUserFromJwt(authToken, slimmed) || slimmed;
        setUser(enriched);
        setToken(authToken);
        return true;
    }, []);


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
        try {
            const teamIdentifier = user?.code || user?.teamCode;
            if (teamIdentifier && token) await api.logout(teamIdentifier);
        } catch (e) {
            console.error("Logout error", e);
        }
        clearInFlightRequests();
        setUser(null);
        setToken(null);
        clearStoredAuthSession();
        // socket disconnect handled by SocketContext reacting to token change or unmounting
    }, [user?.code, user?.teamCode, token]);

    const value = useMemo(() => ({
        user,
        token,
        login,
        logout,
        refreshUser,
        completeSessionLogin,
        loading,
        isAuthenticated: Boolean(user && token)
    }), [user, token, login, logout, refreshUser, completeSessionLogin, loading]);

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
