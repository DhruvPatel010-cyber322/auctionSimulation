import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import io from 'socket.io-client';
import { useAuth } from './AuthContext';
import { clearStoredAuthSession } from '../utils/jwt';
import { clearInFlightRequests } from '../utils/inFlightDedup';

import { API_BASE_URL } from '../config';

const SocketContext = createContext({ socket: null });

export const useSocket = () => {
    const context = useContext(SocketContext);
    if (context === undefined) {
        throw new Error('useSocket must be used within a SocketProvider');
    }
    return context;
};

export const SocketProvider = ({ children }) => {
    const [socket, setSocket] = useState(null);
    const { token, user } = useAuth();

    useEffect(() => {
        // Only open an auction Socket.IO connection once the user has a tournament
        // or a team/admin/spectator session. Pre-tournament lobby users (role: 'user'
        // with no tournamentId) should not connect yet, otherwise socketHandler rejects
        // with "Authentication error: tournamentId is required" and triggers a logout loop.
        const hasAuctionContext = Boolean(
            token &&
            user &&
            (user.seasonId ||
                user.tournamentId ||
                user.role === 'team' ||
                user.role === 'admin' ||
                user.role === 'spectator')
        );

        if (hasAuctionContext) {
            const newSocket = io(API_BASE_URL, {
                auth: {
                    token,
                    seasonId: user.seasonId || null,
                    tournamentId: user.tournamentId || null
                },
                transports: ['websocket']
            });

            newSocket.on('connect_error', (err) => {
                console.error("Socket Connection Error:", err.message);
                if (
                    err.message.includes("Authentication error") &&
                    !err.message.includes("tournamentId is required") &&
                    !err.message.includes("seasonId is required")
                ) {
                    console.warn("Socket auth failed, logging out...");
                    clearInFlightRequests();
                    clearStoredAuthSession();
                    if (typeof window !== 'undefined') {
                        window.dispatchEvent(new CustomEvent('auth:session-expired', { detail: { message: err.message } }));
                        const path = window.location.pathname || '';
                        if (!path.startsWith('/email-login') && !path.startsWith('/login')) {
                            window.location.href = '/email-login?reason=session_expired';
                        }
                    }
                }
            });

            setSocket(newSocket);

            // Cleanup: remove listeners and disconnect before re-creating or logging out
            return () => {
                newSocket.off('connect_error');
                newSocket.disconnect();
                setSocket(null);
            };
        }
        setSocket(null);
    }, [token, user?.seasonId, user?.tournamentId, user?.teamCode, user?.role]);

    const contextValue = useMemo(
        () => ({ socket, isConnected: Boolean(socket) }),
        [socket]
    );

    return (
        <SocketContext.Provider value={contextValue}>
            {children}
        </SocketContext.Provider>
    );
};
