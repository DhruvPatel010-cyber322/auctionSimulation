import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import io from 'socket.io-client';
import { useAuth } from './AuthContext';
import { clearStoredAuthSession } from '../utils/jwt';
import { clearInFlightRequests } from '../utils/inFlightDedup';
import { resetClockSync, subscribeClockSync, syncClockWithSocket } from '../utils/clockSync';
import { API_BASE_URL } from '../config';

const SocketContext = createContext({
    socket: null,
    isConnected: false,
    clockCalibrated: false,
    clockOffsetMs: 0,
    clockRttMs: null,
    syncClock: async () => false
});

export const useSocket = () => {
    const context = useContext(SocketContext);
    if (context === undefined) {
        throw new Error('useSocket must be used within a SocketProvider');
    }
    return context;
};

export const SocketProvider = ({ children }) => {
    const [socket, setSocket] = useState(null);
    const [isConnected, setIsConnected] = useState(false);
    const [clockMeta, setClockMeta] = useState({
        calibrated: false,
        offsetMs: 0,
        bestRttMs: null
    });
    const socketRef = useRef(null);
    const { token, user } = useAuth();

    useEffect(() => {
        return subscribeClockSync((diag) => {
            setClockMeta({
                calibrated: Boolean(diag.calibrated),
                offsetMs: diag.offsetMs ?? 0,
                bestRttMs: diag.bestRttMs ?? null
            });
        });
    }, []);

    const syncClock = useCallback((opts) => {
        if (!socketRef.current?.connected) return Promise.resolve(false);
        return syncClockWithSocket(socketRef.current, opts);
    }, []);

    useEffect(() => {
        // Only open an auction Socket.IO connection once the user has a tournament
        // or a team/admin/spectator session. Pre-tournament lobby users should not connect yet.
        const hasAuctionContext = Boolean(
            token &&
            user &&
            (user.seasonId ||
                user.tournamentId ||
                user.role === 'team' ||
                user.role === 'admin' ||
                user.role === 'spectator')
        );

        if (!hasAuctionContext) {
            socketRef.current = null;
            setSocket(null);
            setIsConnected(false);
            resetClockSync();
            return;
        }

        const newSocket = io(API_BASE_URL, {
            auth: {
                token,
                seasonId: user.seasonId || null,
                tournamentId: user.tournamentId || null
            },
            transports: ['websocket', 'polling'],
            reconnection: true,
            reconnectionAttempts: Infinity,
            reconnectionDelay: 600,
            reconnectionDelayMax: 4000,
            timeout: 10000
        });

        socketRef.current = newSocket;

        const handleConnect = () => {
            setIsConnected(true);
            syncClockWithSocket(newSocket, { samplesCount: 3, spacingMs: 90 });
        };

        const handleDisconnect = () => {
            setIsConnected(false);
        };

        const handleConnectError = (err) => {
            setIsConnected(false);
            console.error('Socket Connection Error:', err.message);
            if (
                err.message.includes('Authentication error') &&
                !err.message.includes('tournamentId is required') &&
                !err.message.includes('seasonId is required')
            ) {
                console.warn('Socket auth failed, logging out...');
                clearInFlightRequests();
                clearStoredAuthSession();
                resetClockSync();
                if (typeof window !== 'undefined') {
                    window.dispatchEvent(new CustomEvent('auth:session-expired', { detail: { message: err.message } }));
                    const path = window.location.pathname || '';
                    if (!path.startsWith('/email-login') && !path.startsWith('/login')) {
                        window.location.href = '/email-login?reason=session_expired';
                    }
                }
            }
        };

        newSocket.on('connect', handleConnect);
        newSocket.on('disconnect', handleDisconnect);
        newSocket.on('connect_error', handleConnectError);

        setSocket(newSocket);
        setIsConnected(Boolean(newSocket.connected));

        // Recalibrate clock on tab resume, network recovery, and gently every 30s while visible
        const handleVisibility = () => {
            if (typeof document !== 'undefined' && document.visibilityState === 'visible' && newSocket.connected) {
                syncClockWithSocket(newSocket, { samplesCount: 2, spacingMs: 80 });
            }
        };
        const handleOnline = () => {
            if (newSocket.connected) {
                syncClockWithSocket(newSocket, { samplesCount: 3, spacingMs: 90 });
            } else {
                newSocket.connect();
            }
        };
        const periodicTimer = setInterval(() => {
            if (typeof document !== 'undefined' && document.visibilityState === 'visible' && newSocket.connected) {
                syncClockWithSocket(newSocket, { samplesCount: 1 });
            }
        }, 30000);

        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', handleVisibility);
        }
        if (typeof window !== 'undefined') {
            window.addEventListener('online', handleOnline);
        }

        return () => {
            clearInterval(periodicTimer);
            if (typeof document !== 'undefined') {
                document.removeEventListener('visibilitychange', handleVisibility);
            }
            if (typeof window !== 'undefined') {
                window.removeEventListener('online', handleOnline);
            }
            newSocket.off('connect', handleConnect);
            newSocket.off('disconnect', handleDisconnect);
            newSocket.off('connect_error', handleConnectError);
            newSocket.disconnect();
            if (socketRef.current === newSocket) {
                socketRef.current = null;
            }
            setSocket(null);
            setIsConnected(false);
        };
    }, [token, user?.seasonId, user?.tournamentId, user?.teamCode, user?.role]);

    const contextValue = useMemo(
        () => ({
            socket,
            isConnected,
            clockCalibrated: clockMeta.calibrated,
            clockOffsetMs: clockMeta.offsetMs,
            clockRttMs: clockMeta.bestRttMs,
            syncClock
        }),
        [socket, isConnected, clockMeta, syncClock]
    );

    return <SocketContext.Provider value={contextValue}>{children}</SocketContext.Provider>;
};
