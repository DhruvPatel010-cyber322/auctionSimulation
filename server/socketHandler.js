import Team from './models/Team.js';
import AuctionState from './models/AuctionState.js';
import Season from './models/Season.js';
import TournamentUser from './models/TournamentUser.js';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { getSeasonContext, hydrateSeasonPlayer, SEASON_PLAYER_POPULATE, resolveLegacySeasonOneTournament } from './utils/seasonContext.js';
import { buildAuctionPayload } from './services/auctionSetService.js';

let ioInstance;
let timerInterval = null;

// Per-tournament room state: roomName -> Map<socketId, teamCode>
const connectedUsersByRoom = new Map();

// Per-tournament timer state: roomName -> { endsAt, isProcessing, tournamentId, kind, resetGeneration }
const activeTimers = new Map();

// Per-room highest committed reset generation: roomName -> number
const roomResetGenerations = new Map();

export const setRoomResetGeneration = (roomName, generation) => {
    if (!roomName) return;
    const nextGen = Number(generation || 0);
    const currGen = Number(roomResetGenerations.get(roomName) || 0);
    if (nextGen >= currGen) {
        roomResetGenerations.set(roomName, nextGen);
    }
};

export const getRoomResetGeneration = (roomName) => Number(roomResetGenerations.get(roomName) || 0);

export const getIO = () => ioInstance;

export const hasActiveTimer = (roomName = 'tournament:season1') => {
    const entry = activeTimers.get(roomName);
    return Boolean(entry && (entry.isProcessing || entry.endsAt));
};

export const getActiveTimersSnapshot = () =>
    Array.from(activeTimers.entries()).map(([roomName, state]) => ({
        roomName,
        endsAt: state.endsAt ? new Date(state.endsAt) : null,
        isProcessing: Boolean(state.isProcessing),
        tournamentId: state.tournamentId || null,
        kind: state.kind || 'BIDDING',
        resetGeneration: Number(state.resetGeneration || 0)
    }));

export const clearActiveTimers = () => {
    activeTimers.clear();
    roomResetGenerations.clear();
};

export const updateAuctionTimer = (endsAt, roomName = 'tournament:season1', tournamentId = null, options = {}) => {
    const currentGen = getRoomResetGeneration(roomName);
    const incomingGen = options?.resetGeneration != null ? Number(options.resetGeneration) : currentGen;

    // Ignore stale timer mutations generated before a committed season reset
    if (incomingGen < currentGen) {
        return false;
    }
    if (incomingGen > currentGen) {
        roomResetGenerations.set(roomName, incomingGen);
    }

    if (!endsAt) {
        activeTimers.delete(roomName);
        return true;
    }
    const kind =
        options?.kind === 'TRANSITION'
            ? 'TRANSITION'
            : options?.kind === 'RTM_DECISION'
                ? 'RTM_DECISION'
                : 'BIDDING';
    activeTimers.set(roomName, {
        endsAt: new Date(endsAt),
        isProcessing: false,
        tournamentId: tournamentId ? String(tournamentId) : null,
        kind,
        resetGeneration: incomingGen
    });
    return true;
};

export const processExpiredAuctionTimers = async (deps = {}) => {
    const now = deps.now ? new Date(deps.now) : new Date();
    let resolveFn = deps.resolveAuctionTurn;
    let advanceFn = deps.advanceSetAfterTransition;
    let resolveRtmFn = deps.resolveExpiredRtmDecision;

    for (const [roomName, timerState] of activeTimers.entries()) {
        try {
            const currentGen = getRoomResetGeneration(roomName);
            const timerGen = Number(timerState.resetGeneration || 0);
            if (timerGen < currentGen) {
                activeTimers.delete(roomName);
                continue;
            }
            if (timerState.endsAt && !timerState.isProcessing && now >= timerState.endsAt) {
                const timerKind = timerState.kind || 'BIDDING';
                console.log(`[Timer:${roomName}] Expired (${timerKind}), processing...`);
                timerState.isProcessing = true;
                timerState.endsAt = null;
                if (timerKind === 'TRANSITION') {
                    if (!advanceFn) {
                        advanceFn = (await import('./services/auctionSetService.js')).advanceSetAfterTransition;
                    }
                    await advanceFn(true, timerState.tournamentId, roomName, { expectedResetGeneration: timerGen });
                } else if (timerKind === 'RTM_DECISION') {
                    if (!resolveRtmFn) {
                        resolveRtmFn = (await import('./services/rtmService.js')).resolveExpiredRtmDecision;
                    }
                    await resolveRtmFn(true, timerState.tournamentId, roomName, { expectedResetGeneration: timerGen });
                } else {
                    if (!resolveFn) {
                        resolveFn = (await import('./controllers/auctionController.js')).resolveAuctionTurn;
                    }
                    await resolveFn(true, timerState.tournamentId, roomName, { expectedResetGeneration: timerGen });
                }
            }
        } catch (err) {
            console.error(`[Timer:${roomName}] Auction Queue Error:`, err);
            timerState.isProcessing = false;
        }
    }
};

// Timer / Auction Loop (idempotent: avoids duplicate loops unless explicitly restarted)
export const startAuctionCheckLoop = ({ restart = false } = {}) => {
    if (timerInterval) {
        if (!restart) return;
        clearInterval(timerInterval);
    }

    timerInterval = setInterval(async () => {
        await processExpiredAuctionTimers();
    }, 250);
};

export const stopAuctionCheckLoop = () => {
    if (timerInterval) {
        clearInterval(timerInterval);
        timerInterval = null;
    }
};

function emitRoomUsersList(io, roomName) {
    const roomMap = connectedUsersByRoom.get(roomName);
    const entries = roomMap ? Array.from(roomMap.values()) : [];
    const teamsSet = new Set();
    let adminsOnline = 0;
    let spectatorsOnline = 0;
    for (const entry of entries) {
        const rawCode = typeof entry === 'string' ? entry : entry?.code;
        const rawRole = typeof entry === 'object' && entry?.role ? String(entry.role).toLowerCase() : null;
        if (rawRole === 'admin' || (!rawRole && String(rawCode || '').toUpperCase() === 'ADMIN')) {
            adminsOnline += 1;
        } else if (rawRole === 'spectator' || (!rawRole && String(rawCode || '').toUpperCase() === 'SPECTATOR')) {
            spectatorsOnline += 1;
        } else if (rawCode) {
            teamsSet.add(String(rawCode).toUpperCase());
        }
    }
    const teams = Array.from(teamsSet);
    // Keep users:active_list strictly team codes (never pollutes online teams with ADMIN/SPECTATOR)
    io.to(roomName).emit('users:active_list', teams);
    io.to(roomName).emit('users:active_presence', {
        teams,
        adminsOnline,
        spectatorsOnline
    });
}

async function loadSyncPayloadForSocket(socket) {
    let ctx;
    const targetSeasonId = socket.seasonId || socket.tournamentId;
    if (targetSeasonId) {
        ctx = await getSeasonContext(targetSeasonId);
    } else {
        ctx = {
            isSeasonOne: true,
            seasonDoc: null,
            seasonId: null,
            parentTournamentId: null,
            scopeFilter: {},
            models: { Team, AuctionState }
        };
    }

    const { Team: TeamModel, AuctionState: AuctionStateModel, Player: PlayerModel } = ctx.models;
    const rawStateQuery = AuctionStateModel.findOne(ctx.scopeFilter);
    const populatedStateQuery = ctx.isSeasonOne
        ? rawStateQuery.populate('currentPlayer')
        : rawStateQuery.populate({ path: 'currentPlayer', populate: SEASON_PLAYER_POPULATE });
    const rawTeamQuery = TeamModel.find(ctx.scopeFilter);

    const [state, teams] = await Promise.all([
        typeof populatedStateQuery.lean === 'function' ? populatedStateQuery.lean() : populatedStateQuery,
        typeof rawTeamQuery.lean === 'function' ? rawTeamQuery.lean() : rawTeamQuery
    ]);
    if (!ctx.models?.Player) {
        ctx.models.Player = PlayerModel || (await import('./models/Player.js')).default;
    }
    return buildAuctionPayload(state, teams, ctx);
}

export const setupSocket = (io) => {
    ioInstance = io;

    // Middleware for Auth & Season Room Validation
    io.use((socket, next) => {
        const token = socket.handshake.auth?.token;
        if (!token) return next(new Error('Authentication error: No token provided'));

        jwt.verify(token, process.env.JWT_SECRET, async (err, decoded) => {
            if (err) return next(new Error('Authentication error: Invalid token'));

            try {
                const role = decoded.role?.toLowerCase();
                if (role !== 'admin' && role !== 'spectator' && !decoded.userId) {
                    return next(new Error('Authentication error: Legacy team-password sessions are retired'));
                }

                // Prefer explicit seasonId over tournamentId (tournamentId is the Parent Tournament in hierarchy)
                const requestedSeasonId =
                    decoded.seasonId ||
                    socket.handshake.auth?.seasonId ||
                    decoded.tournamentId ||
                    socket.handshake.auth?.tournamentId ||
                    null;

                if (requestedSeasonId) {
                    const seasonDoc = await Season.findById(requestedSeasonId);
                    if (!seasonDoc) {
                        return next(new Error('Authentication error: Season not found'));
                    }

                    if (role !== 'admin' && role !== 'spectator' && decoded.userId) {
                        let membership = await TournamentUser.findOne({
                            seasonId: seasonDoc._id,
                            user: decoded.userId
                        });
                        if (!membership) {
                            membership = await TournamentUser.findOne({
                                tournament: seasonDoc._id,
                                user: decoded.userId,
                                $or: [{ seasonId: { $exists: false } }, { seasonId: null }]
                            });
                        }
                        if (!membership) {
                            return next(new Error('Authentication error: Not a member of this season'));
                        }
                    }

                    socket.seasonId = String(seasonDoc._id);
                    socket.tournamentId = String(seasonDoc._id);
                    socket.parentTournamentId = seasonDoc.tournamentId ? String(seasonDoc.tournamentId) : null;
                    socket.tournamentRoom = `season:${seasonDoc._id}`;
                    socket.legacyRoom = `tournament:${seasonDoc._id}`;
                    socket.user = decoded;
                    return next();
                }

                // Admin without explicit seasonId defaults to Season 1 legacy room
                if (decoded.role?.toLowerCase() === 'admin') {
                    let legacySeason = null;
                    try {
                        legacySeason = await resolveLegacySeasonOneTournament();
                    } catch {
                        legacySeason = null;
                    }
                    socket.seasonId = legacySeason ? String(legacySeason._id) : null;
                    socket.tournamentId = socket.seasonId;
                    socket.parentTournamentId = legacySeason?.tournamentId ? String(legacySeason.tournamentId) : null;
                    socket.tournamentRoom = legacySeason
                        ? `season:${legacySeason._id}`
                        : 'tournament:season1';
                    socket.legacyRoom = legacySeason ? `tournament:${legacySeason._id}` : null;
                    socket.user = decoded;
                    return next();
                }

                return next(new Error('Authentication error: seasonId is required'));
            } catch (dbErr) {
                console.error('Socket Auth DB Error:', dbErr);
                return next(new Error('Authentication error: Internal Server Error'));
            }
        });
    });

    io.on('connection', async (socket) => {
        const socketRole = String(socket.user?.role || '').toLowerCase();
        const teamCode =
            socketRole === 'admin'
                ? 'ADMIN'
                : socketRole === 'spectator'
                ? 'SPECTATOR'
                : (socket.user.teamCode || 'TEAM');
        const roomName = socket.tournamentRoom || 'tournament:season1';

        socket.join(roomName);
        if (socket.legacyRoom && socket.legacyRoom !== roomName) {
            socket.join(socket.legacyRoom);
        }
        console.log(`Socket connected: ${socket.id} (User: ${teamCode}, Room: ${roomName})`);

        if (!connectedUsersByRoom.has(roomName)) {
            connectedUsersByRoom.set(roomName, new Map());
        }
        connectedUsersByRoom.get(roomName).set(socket.id, { code: teamCode, role: socketRole });
        emitRoomUsersList(io, roomName);

        try {
            const payload = await loadSyncPayloadForSocket(socket);
            socket.emit('auction:sync', payload);
        } catch (err) {
            console.error(err);
        }

        socket.on('auction:time_sync', (payload, ack) => {
            const reply = {
                clientSentAt: payload?.clientSentAt ?? null,
                serverTime: Date.now()
            };
            if (typeof ack === 'function') {
                ack(reply);
            } else {
                socket.emit('auction:time_sync_reply', reply);
            }
        });

        socket.on('auction:request_sync', async (requestedSeasonId = null) => {
            try {
                const isAdmin = socket.user?.role?.toLowerCase() === 'admin';
                if (isAdmin && requestedSeasonId && mongoose.Types.ObjectId.isValid(String(requestedSeasonId))) {
                    const seasonDoc = await Season.findById(requestedSeasonId);
                    if (!seasonDoc) return;
                    socket.seasonId = String(seasonDoc._id);
                    socket.tournamentId = String(seasonDoc._id);
                }
                const payload = await loadSyncPayloadForSocket(socket);
                socket.emit('auction:sync', payload);
            } catch (err) {
                console.error('Manual sync error', err);
            }
        });

        socket.on('season:join_admin_room', async (targetSeasonId) => {
            if (socket.user?.role?.toLowerCase() !== 'admin') return;
            if (!targetSeasonId || !mongoose.Types.ObjectId.isValid(String(targetSeasonId))) return;

            try {
                const seasonDoc = await Season.findById(targetSeasonId);
                if (!seasonDoc) return;

                const prevRoom = socket.tournamentRoom || roomName;
                const nextRoom = `season:${seasonDoc._id}`;
                const nextLegacyRoom = `tournament:${seasonDoc._id}`;

                if (typeof socket.leave === 'function') {
                    if (prevRoom && prevRoom !== nextRoom) {
                        socket.leave(prevRoom);
                    }
                    if (socket.legacyRoom && socket.legacyRoom !== nextLegacyRoom) {
                        socket.leave(socket.legacyRoom);
                    }
                }

                if (prevRoom && prevRoom !== nextRoom) {
                    const prevMap = connectedUsersByRoom.get(prevRoom);
                    if (prevMap) {
                        prevMap.delete(socket.id);
                        if (prevMap.size === 0) connectedUsersByRoom.delete(prevRoom);
                        emitRoomUsersList(io, prevRoom);
                    }
                    if (!connectedUsersByRoom.has(nextRoom)) {
                        connectedUsersByRoom.set(nextRoom, new Map());
                    }
                    connectedUsersByRoom.get(nextRoom).set(socket.id, teamCode);
                    emitRoomUsersList(io, nextRoom);
                }

                socket.seasonId = String(seasonDoc._id);
                socket.tournamentId = String(seasonDoc._id);
                socket.parentTournamentId = seasonDoc.tournamentId ? String(seasonDoc.tournamentId) : null;
                socket.tournamentRoom = nextRoom;
                socket.legacyRoom = nextLegacyRoom;

                socket.join(nextRoom);
                socket.join(nextLegacyRoom);

                const payload = await loadSyncPayloadForSocket(socket);
                socket.emit('auction:sync', payload);
            } catch (err) {
                console.error('Failed to join admin season room', err);
            }
        });

        socket.on('disconnect', async () => {
            const activeRoom = socket.tournamentRoom || roomName;
            console.log(`Socket disconnected: ${socket.id} (User: ${teamCode}, Room: ${activeRoom})`);
            const roomMap = connectedUsersByRoom.get(activeRoom);
            if (roomMap) {
                roomMap.delete(socket.id);
                if (roomMap.size === 0) connectedUsersByRoom.delete(activeRoom);
            }
            emitRoomUsersList(io, activeRoom);
        });
    });
};
