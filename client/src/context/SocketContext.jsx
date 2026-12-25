import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import io from 'socket.io-client';
import { useAuth } from './AuthContext';
import { clearStoredAuthSession } from '../utils/jwt';
import { clearInFlightRequests } from '../utils/inFlightDedup';
import { sanitizeInternalReturnPath } from '../utils/seasonSession';
import { resetClockSync, subscribeClockSync, syncClockWithSocket } from '../utils/clockSync';
import {
    isExpectedLifecycleSocketError,
    shouldOpenAuctionSocket
} from '../utils/socketLifecycle';
import { API_BASE_URL } from '../config';

const SocketContext = createContext({
    socket: null,
    isConnected: false,
    clockCalibrated: false,
    clockOffsetMs: 0,
    clockRttMs: null,
    syncClock: async () => false
});

// eslint-disable-next-line react-refresh/only-export-components
export const useSocket = () => {
    const context = useContext(SocketContext);
    if (context === undefined) {
        throw new Error('useSocket must be used within a SocketProvider');
    }
    return context;
};

export const SocketProvider = ({ children }) => {
    const location = useLocation();
    const [socket, setSocket] = useState(null);
    const [isConnected, setIsConnected] = useState(false);
    const [clockMeta, setClockMeta] = useState({
        calibrated: false,
        offsetMs: 0,
        bestRttMs: null
    });
    const socketRef = useRef(null);
    const { token, user } = useAuth();
    const shouldConnect = shouldOpenAuctionSocket({
        pathname: location.pathname,
        token,
        user
    });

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

    const userSeasonId = user?.seasonId || null;
    const userTournamentId = user?.tournamentId || null;
    const userTeamCode = user?.teamCode || null;
    const userRole = user?.role || null;

    useEffect(() => {
        if (!shouldConnect || !token || !userRole) {
            socketRef.current = null;
            resetClockSync();
            return;
        }

        let isPageLeaving = false;
        let needsResyncOnConnect = false;
        let disposed = false;

        const newSocket = io(API_BASE_URL, {
            auth: {
                token,
                seasonId: userSeasonId,
                tournamentId: userTournamentId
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
            if (disposed) return;
            setSocket(newSocket);
            setIsConnected(true);
            syncClockWithSocket(newSocket, { samplesCount: 3, spacingMs: 90 });
            if (needsResyncOnConnect) {
                needsResyncOnConnect = false;
                newSocket.emit('auction:request_sync');
            }
        };

        const handleDisconnect = (reason) => {
            if (disposed) return;
            setIsConnected(false);
            if (!isPageLeaving && reason !== 'io client disconnect') {
                needsResyncOnConnect = true;
            }
        };

        const handleConnectError = (err) => {
            if (disposed) return;
            setIsConnected(false);
            const message = err?.message || '';

            // Distinguish browser bfcache/pagehide lifecycle disconnects from real failures
            if (isExpectedLifecycleSocketError({ isPageLeaving, message })) {
                return;
            }

            if (
                message.includes('Authentication error') &&
                !message.includes('tournamentId is required') &&
                !message.includes('seasonId is required')
            ) {
                console.warn('Socket auth failed, logging out...');
                clearInFlightRequests();
                clearStoredAuthSession();
                resetClockSync();
                if (typeof window !== 'undefined') {
                    window.dispatchEvent(new CustomEvent('auth:session-expired', { detail: { message } }));
                    const path = window.location.pathname || '';
                    if (!path.startsWith('/email-login') && !path.startsWith('/login')) {
                        const currentDest = `${path}${window.location.search || ''}${window.location.hash || ''}`;
                        const safeReturn = sanitizeInternalReturnPath(currentDest, { fallback: '', role: 'admin' });
                        window.location.href = safeReturn
                            ? `/email-login?reason=session_expired&returnTo=${encodeURIComponent(safeReturn)}`
                            : '/email-login?reason=session_expired';
                    }
                }
                return;
            }

            console.error('Socket Connection Error:', message);
        };

        newSocket.on('connect', handleConnect);
        newSocket.on('disconnect', handleDisconnect);
        newSocket.on('connect_error', handleConnectError);

        // Cleanly close before entering Back-Forward Cache (bfcache) and restore on return
        const handlePageHide = () => {
            isPageLeaving = true;
            needsResyncOnConnect = true;
            if (newSocket.connected || newSocket.active) {
                newSocket.disconnect();
            }
        };

        const handlePageShow = (event) => {
            const wasLeaving = isPageLeaving;
            isPageLeaving = false;
            if (event?.persisted || wasLeaving) {
                needsResyncOnConnect = true;
                if (!newSocket.connected) {
                    newSocket.connect();
                } else {
                    needsResyncOnConnect = false;
                    syncClockWithSocket(newSocket, { samplesCount: 3, spacingMs: 90 });
                    newSocket.emit('auction:request_sync');
                }
            }
        };

        const handleVisibility = () => {
            if (typeof document === 'undefined' || document.visibilityState !== 'visible') return;
            isPageLeaving = false;
            if (newSocket.connected) {
                syncClockWithSocket(newSocket, { samplesCount: 2, spacingMs: 80 });
            } else {
                needsResyncOnConnect = true;
                newSocket.connect();
            }
        };

        const handleOnline = () => {
            isPageLeaving = false;
            if (newSocket.connected) {
                syncClockWithSocket(newSocket, { samplesCount: 3, spacingMs: 90 });
                newSocket.emit('auction:request_sync');
            } else {
                needsResyncOnConnect = true;
                newSocket.connect();
            }
        };

        const periodicTimer = setInterval(() => {
            if (typeof document !== 'undefined' && document.visibilityState === 'visible' && newSocket.connected && !isPageLeaving) {
                syncClockWithSocket(newSocket, { samplesCount: 1 });
            }
        }, 30000);

        if (typeof document !== 'undefined') {
            document.addEventListener('visibilitychange', handleVisibility);
        }
        if (typeof window !== 'undefined') {
            window.addEventListener('pagehide', handlePageHide);
            window.addEventListener('pageshow', handlePageShow);
            window.addEventListener('online', handleOnline);
        }

        return () => {
            disposed = true;
            isPageLeaving = true;
            clearInterval(periodicTimer);
            if (typeof document !== 'undefined') {
                document.removeEventListener('visibilitychange', handleVisibility);
            }
            if (typeof window !== 'undefined') {
                window.removeEventListener('pagehide', handlePageHide);
                window.removeEventListener('pageshow', handlePageShow);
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
    }, [shouldConnect, token, userSeasonId, userTournamentId, userTeamCode, userRole]);

    const contextValue = useMemo(
        () => ({
            socket: shouldConnect ? socket : null,
            isConnected: shouldConnect ? isConnected : false,
            clockCalibrated: clockMeta.calibrated,
            clockOffsetMs: clockMeta.offsetMs,
            clockRttMs: clockMeta.bestRttMs,
            syncClock
        }),
        [shouldConnect, socket, isConnected, clockMeta, syncClock]
    );

    return <SocketContext.Provider value={contextValue}>{children}</SocketContext.Provider>;
};
