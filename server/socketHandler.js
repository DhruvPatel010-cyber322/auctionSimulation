import Team from './models/Team.js';
import AuctionState from './models/AuctionState.js';
import Tournament from './models/Tournament.js';
import TournamentUser from './models/TournamentUser.js';
import jwt from 'jsonwebtoken';
import { getSeasonContext, hydrateSeasonPlayer, resolveLegacySeasonOneTournament } from './utils/seasonContext.js';

let ioInstance;
let timerInterval = null;

// Per-tournament room state: roomName -> Map<socketId, teamCode>
const connectedUsersByRoom = new Map();

// Per-tournament timer state: roomName -> { endsAt, isProcessing, tournamentId }
const activeTimers = new Map();

export const getIO = () => ioInstance;

export const updateAuctionTimer = (endsAt, roomName = 'tournament:season1', tournamentId = null) => {
    if (!endsAt) {
        activeTimers.delete(roomName);
        return;
    }
    activeTimers.set(roomName, {
        endsAt: new Date(endsAt),
        isProcessing: false,
        tournamentId: tournamentId ? String(tournamentId) : null
    });
};

// Timer / Auction Loop (checks all active tournament rooms independently)
export const startAuctionCheckLoop = () => {
    if (timerInterval) clearInterval(timerInterval);

    timerInterval = setInterval(async () => {
        const now = new Date();
        for (const [roomName, timerState] of activeTimers.entries()) {
            try {
                if (timerState.endsAt && !timerState.isProcessing && now >= timerState.endsAt) {
                    console.log(`[Timer:${roomName}] Expired, resolving turn...`);
                    timerState.isProcessing = true;
                    timerState.endsAt = null;

                    const controller = await import('./controllers/auctionController.js');
                    await controller.resolveAuctionTurn(true, timerState.tournamentId, roomName);
                }
            } catch (err) {
                console.error(`[Timer:${roomName}] Auction Queue Error:`, err);
                timerState.isProcessing = false;
            }
        }
    }, 1000);
};

export const stopAuctionCheckLoop = () => {
    if (timerInterval) clearInterval(timerInterval);
};

function emitRoomUsersList(io, roomName) {
    const roomMap = connectedUsersByRoom.get(roomName);
    const activeList = roomMap ? Array.from(new Set(roomMap.values())) : [];
    io.to(roomName).emit('users:active_list', activeList);
}

async function loadSyncPayloadForSocket(socket) {
    let ctx;
    if (socket.tournamentId) {
        ctx = await getSeasonContext(socket.tournamentId);
    } else {
        ctx = {
            isSeasonOne: true,
            scopeFilter: {},
            models: { Team, AuctionState }
        };
    }

    const { Team: TeamModel, AuctionState: AuctionStateModel } = ctx.models;
    const stateQuery = AuctionStateModel.findOne(ctx.scopeFilter);
    const state = ctx.isSeasonOne
        ? await stateQuery.populate('currentPlayer')
        : await stateQuery.populate({ path: 'currentPlayer', populate: { path: 'masterPlayerId' } });

    const teams = await TeamModel.find(ctx.scopeFilter);

    let timerVal = 0;
    if (state?.timerEndsAt && state.status === 'ACTIVE') {
        timerVal = Math.max(0, Math.ceil((new Date(state.timerEndsAt) - new Date()) / 1000));
    }

    const standardizedTeams = teams.map(t => ({
        ...t.toObject(),
        id: t.code,
        budget: t.remainingPurse
    }));

    let highestBidderObj = null;
    if (state && state.highestBidder) {
        const bidderTeam = standardizedTeams.find(t => t.code === state.highestBidder);
        highestBidderObj = bidderTeam
            ? { id: bidderTeam.code, name: bidderTeam.name }
            : { id: state.highestBidder, name: 'Unknown' };
    }

    const stateObj = state ? state.toObject() : {};
    if (!ctx.isSeasonOne && stateObj.currentPlayer) {
        stateObj.currentPlayer = hydrateSeasonPlayer(stateObj.currentPlayer);
    }

    return {
        ...stateObj,
        highestBidder: highestBidderObj,
        teams: standardizedTeams,
        timer: timerVal,
        timerEndsAt: state?.timerEndsAt
    };
}

export const setupSocket = (io) => {
    ioInstance = io;

    // Middleware for Auth & Tournament Room Validation
    io.use((socket, next) => {
        const token = socket.handshake.auth?.token;
        if (!token) return next(new Error('Authentication error: No token provided'));

        jwt.verify(token, process.env.JWT_SECRET, async (err, decoded) => {
            if (err) return next(new Error('Authentication error: Invalid token'));

            try {
                const requestedTournamentId = decoded.tournamentId || socket.handshake.auth?.tournamentId || null;

                if (requestedTournamentId) {
                    const tournament = await Tournament.findById(requestedTournamentId);
                    if (!tournament) {
                        return next(new Error('Authentication error: Tournament not found'));
                    }

                    const role = decoded.role?.toLowerCase();
                    if (role !== 'admin' && role !== 'spectator' && decoded.userId) {
                        const membership = await TournamentUser.findOne({
                            tournament: tournament._id,
                            user: decoded.userId
                        });
                        if (!membership) {
                            return next(new Error('Authentication error: Not a member of this tournament'));
                        }
                    }

                    socket.tournamentId = String(tournament._id);
                    socket.tournamentRoom = `tournament:${tournament._id}`;
                    socket.user = decoded;
                    return next();
                }

                // Legacy Season 1 team-code token (no userId, has sessionId)
                if (decoded.role?.toLowerCase() === 'team' && decoded.sessionId && !decoded.userId) {
                    const team = await Team.findOne({ code: decoded.teamCode });
                    if (!team) {
                        return next(new Error('Authentication error: Team not found'));
                    }
                    if (team.activeSessionId !== decoded.sessionId) {
                        return next(new Error('Authentication error: Session expired or invalid'));
                    }

                    let legacyTournament = null;
                    try {
                        legacyTournament = await resolveLegacySeasonOneTournament();
                    } catch {
                        legacyTournament = null;
                    }

                    socket.tournamentId = legacyTournament ? String(legacyTournament._id) : null;
                    socket.tournamentRoom = legacyTournament
                        ? `tournament:${legacyTournament._id}`
                        : 'tournament:season1';
                    socket.user = decoded;
                    return next();
                }

                // Admin without explicit tournamentId defaults to admin-global or Season 1 legacy room
                if (decoded.role?.toLowerCase() === 'admin') {
                    let legacyTournament = null;
                    try {
                        legacyTournament = await resolveLegacySeasonOneTournament();
                    } catch {
                        legacyTournament = null;
                    }
                    socket.tournamentId = legacyTournament ? String(legacyTournament._id) : null;
                    socket.tournamentRoom = legacyTournament
                        ? `tournament:${legacyTournament._id}`
                        : 'tournament:season1';
                    socket.user = decoded;
                    return next();
                }

                return next(new Error('Authentication error: tournamentId is required'));
            } catch (dbErr) {
                console.error('Socket Auth DB Error:', dbErr);
                return next(new Error('Authentication error: Internal Server Error'));
            }
        });
    });

    io.on('connection', async (socket) => {
        const teamCode = socket.user.teamCode || 'ADMIN';
        const roomName = socket.tournamentRoom || 'tournament:season1';

        socket.join(roomName);
        console.log(`Socket connected: ${socket.id} (User: ${teamCode}, Room: ${roomName})`);

        if (!connectedUsersByRoom.has(roomName)) {
            connectedUsersByRoom.set(roomName, new Map());
        }
        connectedUsersByRoom.get(roomName).set(socket.id, teamCode);
        emitRoomUsersList(io, roomName);

        try {
            const payload = await loadSyncPayloadForSocket(socket);
            socket.emit('auction:sync', payload);
        } catch (err) {
            console.error(err);
        }

        socket.on('auction:request_sync', async () => {
            try {
                const payload = await loadSyncPayloadForSocket(socket);
                socket.emit('auction:sync', payload);
            } catch (err) {
                console.error('Manual sync error', err);
            }
        });

        socket.on('disconnect', async () => {
            console.log(`Socket disconnected: ${socket.id} (User: ${teamCode}, Room: ${roomName})`);
            const roomMap = connectedUsersByRoom.get(roomName);
            if (roomMap) {
                roomMap.delete(socket.id);
                if (roomMap.size === 0) connectedUsersByRoom.delete(roomName);
            }
            emitRoomUsersList(io, roomName);
        });
    });
};
