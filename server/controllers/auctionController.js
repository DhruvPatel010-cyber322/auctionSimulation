import mongoose from 'mongoose';
import { getIO, updateAuctionTimer } from '../socketHandler.js';
import {
    getSeasonContext,
    hydrateSeasonPlayer,
    resolveControllerContext,
    SeasonContextError
} from '../utils/seasonContext.js';
import {
    assertTournamentWritable,
    TOURNAMENT_OPERATIONS,
    TournamentPolicyError
} from '../utils/tournamentPolicy.js';
import { openRtmOpportunityIfEligible } from '../services/rtmService.js';

function handleControllerError(res, error) {
    if (error instanceof SeasonContextError || error instanceof TournamentPolicyError) {
        return res.status(error.statusCode).json({ message: error.message });
    }
    return res.status(500).json({ message: error.message });
}

// Helper to get or create the scoped AuctionState
const getAuctionState = async (ctx) => {
    const { AuctionState } = ctx.models;
    let state = await AuctionState.findOne(ctx.scopeFilter);
    if (!state) {
        const createPayload = {
            status: 'WAITING',
            timerEndsAt: null
        };
        if (!ctx.isSeasonOne) {
            createPayload.seasonId = ctx.seasonId;
            createPayload.tournamentId = ctx.parentTournamentId;
            createPayload.season = ctx.seasonNumber ?? ctx.season;
        }
        state = await AuctionState.create(createPayload);
    }
    return state;
};

async function populateCurrentPlayer(ctx, state) {
    if (!state) return state;
    if (ctx.isSeasonOne) {
        await state.populate('currentPlayer');
    } else {
        await state.populate({ path: 'currentPlayer', populate: { path: 'masterPlayerId' } });
    }
    return state;
}

async function pickNextAvailablePlayer(ctx) {
    const { Player } = ctx.models;
    if (ctx.isSeasonOne) {
        const minSetDoc = await Player.findOne({ status: 'AVAILABLE' }).sort({ set: 1 }).select('set');
        if (!minSetDoc) return null;
        const randomPlayers = await Player.aggregate([
            { $match: { status: 'AVAILABLE', set: minSetDoc.set } },
            { $sample: { size: 1 } }
        ]);
        if (randomPlayers.length === 0) return null;
        return Player.findById(randomPlayers[0]._id);
    }

    // Season 2+: SeasonPlayer references Master Player for `set`
    const available = await Player.find({ ...ctx.scopeFilter, status: 'AVAILABLE' })
        .populate('masterPlayerId');
    if (available.length === 0) return null;

    let minSet = Infinity;
    for (const sp of available) {
        const setVal = Number(sp.masterPlayerId?.set ?? 1);
        if (setVal < minSet) minSet = setVal;
    }
    const candidates = available.filter(sp => Number(sp.masterPlayerId?.set ?? 1) === minSet);
    return candidates[Math.floor(Math.random() * candidates.length)];
}

// --- STANDARDIZATION HELPER ---
const getStandardizedState = (state, teams, ctx = null) => {
    const stateObj = state.toObject ? state.toObject() : { ...state };
    if (ctx && !ctx.isSeasonOne && stateObj.currentPlayer) {
        stateObj.currentPlayer = hydrateSeasonPlayer(stateObj.currentPlayer);
    }

    const standardizedTeams = teams.map(t => {
        const tObj = t.toObject ? t.toObject() : { ...t };
        return {
            ...tObj,
            id: tObj.code,
            budget: tObj.remainingPurse
        };
    });

    let highestBidderObj = null;
    if (stateObj.highestBidder) {
        const bidderTeam = standardizedTeams.find(t => t.code === stateObj.highestBidder);
        highestBidderObj = bidderTeam
            ? { id: bidderTeam.code, name: bidderTeam.name, logo: bidderTeam.logo }
            : { id: stateObj.highestBidder, name: 'Unknown' };
    }

    return {
        ...stateObj,
        highestBidder: highestBidderObj,
        teams: standardizedTeams
    };
};

export const endTurn = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.AUCTION_BID });
        const state = await getAuctionState(ctx);
        if (!state) return res.status(404).json({ message: 'Auction state not found' });

        const { winner, amount } = req.body;
        if (winner) {
            state.highestBidder = winner;
            state.currentBid = amount;
        } else {
            state.highestBidder = null;
        }
        state.timerEndsAt = null;
        state.status = 'RESOLVING';
        await state.save();
        updateAuctionTimer(null, ctx.roomName, ctx.seasonId);

        await resolveAuctionTurn(false, ctx.seasonId, ctx.roomName);
        res.json({ success: true });
    } catch (error) {
        handleControllerError(res, error);
    }
};

export const resetTimer = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.AUCTION_BID });
        const { AuctionState, Team } = ctx.models;
        const state = await getAuctionState(ctx);
        const io = getIO();

        if (req.query.action === 'pause') {
            state.status = 'PAUSED';
            if (state.timerEndsAt) {
                state.remainingTime = Math.max(0, state.timerEndsAt - new Date());
            }
            state.timerEndsAt = null;
        } else if (req.query.action === 'resume') {
            state.status = 'ACTIVE';
            const durationToAdd = state.remainingTime || 10000;
            state.timerEndsAt = new Date(Date.now() + durationToAdd);
            state.remainingTime = null;
        } else if (req.query.action === 'reset') {
            state.timerEndsAt = new Date(Date.now() + 10000);
            state.status = 'ACTIVE';
            state.remainingTime = null;
            state.highestBidder = null;
            state.bidHistory = [];
            await populateCurrentPlayer(ctx, state);
            const hydrated = hydrateSeasonPlayer(state.currentPlayer);
            state.currentBid = hydrated ? hydrated.basePrice : 0;
        }
        await state.save();

        updateAuctionTimer(state.timerEndsAt, ctx.roomName, ctx.seasonId);

        if (io) {
            const fullState = await populateCurrentPlayer(ctx, await AuctionState.findById(state._id));
            const teams = await Team.find(ctx.scopeFilter);
            const payload = getStandardizedState(fullState, teams, ctx);
            io.to(ctx.roomName).emit('auction:state', payload);
        }

        res.json({ success: true });
    } catch (error) {
        handleControllerError(res, error);
    }
};

export const getAuctionStatus = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.READ });
        const { Team } = ctx.models;
        const state = await populateCurrentPlayer(ctx, await getAuctionState(ctx));
        const teams = await Team.find(ctx.scopeFilter);
        const payload = getStandardizedState(state, teams, ctx);
        res.json(payload);
    } catch (error) {
        handleControllerError(res, error);
    }
};

export const startAuction = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.AUCTION_BID });
        const { AuctionState, Player, Team } = ctx.models;

        if (ctx.retentionSupported && !ctx.seasonDoc?.retentionLocked) {
            return res.status(409).json({ message: 'Retention must be locked before starting the Season 2+ auction.' });
        }

        let state = await getAuctionState(ctx);

        if (state.rtmState?.active) {
            return res.status(409).json({ message: 'Cannot start or advance auction while an RTM decision is pending.' });
        }

        if (state.status === 'ACTIVE' && state.currentPlayer) {
            return res.status(400).json({ message: 'Auction is already active' });
        }

        await Player.updateMany({ ...ctx.scopeFilter, status: 'LIVE' }, { $set: { status: 'AVAILABLE' } });

        const nextPlayer = await pickNextAvailablePlayer(ctx);
        if (!nextPlayer) {
            return res.status(404).json({ message: 'No available players left' });
        }

        const hydratedNext = hydrateSeasonPlayer(nextPlayer);
        nextPlayer.status = 'LIVE';
        await nextPlayer.save();

        state.status = 'ACTIVE';
        state.currentPlayer = nextPlayer._id;
        state.currentBid = hydratedNext.basePrice;
        state.highestBidder = null;
        state.bidHistory = [];
        state.bidDuration = 10;
        state.timerEndsAt = new Date(Date.now() + (state.bidDuration * 1000));
        await state.save();

        updateAuctionTimer(state.timerEndsAt, ctx.roomName, ctx.seasonId);

        const fullState = await populateCurrentPlayer(ctx, await AuctionState.findById(state._id));
        const teams = await Team.find(ctx.scopeFilter);
        const standardizedState = getStandardizedState(fullState, teams, ctx);

        const io = getIO();
        if (io) {
            io.to(ctx.roomName).emit('auctionStart', {
                currentPlayer: standardizedState.currentPlayer,
                currentBid: fullState.currentBid,
                timerEndsAt: state.timerEndsAt
            });
            io.to(ctx.roomName).emit('auction:state', standardizedState);
        }

        res.json({ success: true, state: standardizedState });
    } catch (error) {
        handleControllerError(res, error);
    }
};

export const nextPlayer = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.AUCTION_BID });
        const { AuctionState, Player, Team } = ctx.models;

        if (ctx.retentionSupported && !ctx.seasonDoc?.retentionLocked) {
            return res.status(409).json({ message: 'Retention must be locked before starting the Season 2+ auction.' });
        }

        const existingState = await getAuctionState(ctx);
        if (existingState.rtmState?.active) {
            return res.status(409).json({ message: 'Cannot advance to next player while an RTM decision is pending.' });
        }

        await Player.updateMany(
            { ...ctx.scopeFilter, status: 'LIVE' },
            { $set: { status: 'AVAILABLE' } }
        );

        await resolveAuctionTurn(false, ctx.seasonId, ctx.roomName);

        const postResolveState = await getAuctionState(ctx);
        if (postResolveState.rtmState?.active) {
            return res.status(409).json({ message: 'RTM opportunity opened for current player; resolve RTM before advancing.' });
        }

        await AuctionState.updateOne(ctx.scopeFilter, {
            status: 'WAITING',
            currentPlayer: null,
            highestBidder: null,
            currentBid: 0,
            timerEndsAt: null,
            bidHistory: [],
            'rtmState.active': false,
            'rtmState.phase': 'NONE'
        });

        const nextP = await pickNextAvailablePlayer(ctx);
        const hydratedNext = hydrateSeasonPlayer(nextP);
        console.log('[nextPlayer] Next Player Found:', hydratedNext ? hydratedNext.name : 'None');

        if (!nextP) {
            return res.status(404).json({ message: 'No more players available' });
        }

        nextP.status = 'LIVE';
        await nextP.save();

        const newState = await AuctionState.findOneAndUpdate(
            ctx.scopeFilter,
            {
                status: 'ACTIVE',
                currentPlayer: nextP._id,
                currentBid: hydratedNext.basePrice,
                highestBidder: null,
                bidHistory: [],
                timerEndsAt: new Date(Date.now() + 10000)
            },
            { new: true, upsert: true }
        );

        updateAuctionTimer(newState.timerEndsAt, ctx.roomName, ctx.seasonId);

        const fullState = await populateCurrentPlayer(ctx, await AuctionState.findById(newState._id));
        const teams = await Team.find(ctx.scopeFilter);
        const standardizedState = getStandardizedState(fullState, teams, ctx);

        const io = getIO();
        if (io) {
            io.to(ctx.roomName).emit('auctionStart', {
                currentPlayer: standardizedState.currentPlayer,
                currentBid: fullState.currentBid,
                timerEndsAt: newState.timerEndsAt
            });
            io.to(ctx.roomName).emit('auction:state', standardizedState);
        }

        res.json({ success: true, message: `Started auction for ${hydratedNext.name}`, state: standardizedState });
    } catch (error) {
        console.error('[nextPlayer] Error:', error);
        handleControllerError(res, error);
    }
};

export const placeBid = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.AUCTION_BID });
        const { AuctionState, Team } = ctx.models;
        const { amount } = req.body;

        const teamCode = req.user?.teamCode;
        if (!teamCode) {
            return res.status(401).json({ message: 'Unauthorized. Please login.' });
        }

        const normalizedTeamId = teamCode.toUpperCase();
        const team = await Team.findOne({ ...ctx.scopeFilter, code: normalizedTeamId });
        if (!team) {
            return res.status(404).json({ message: 'Team not found' });
        }

        let state = await getAuctionState(ctx);
        if (state.rtmState?.active) {
            return res.status(409).json({ message: 'Bidding is paused while an RTM decision is pending.' });
        }
        if (state.status !== 'ACTIVE' || !state.currentPlayer) {
            return res.status(400).json({ message: 'No active auction' });
        }

        await populateCurrentPlayer(ctx, state);
        const player = hydrateSeasonPlayer(state.currentPlayer);

        if (team.squadSize >= 25) {
            return res.status(400).json({ message: 'Maximum squad size of 25 reached' });
        }

        if (team.overseasCount >= 8 && player.country !== 'India') {
            return res.status(400).json({ message: 'Maximum overseas limit of 8 reached' });
        }

        if (state.highestBidder === team.code) {
            return res.status(400).json({ message: 'You already hold the highest bid' });
        }

        const newBidAmount = Math.round(parseFloat(amount) * 100) / 100;
        if (isNaN(newBidAmount) || newBidAmount <= 0) {
            return res.status(400).json({ message: 'Invalid bid amount' });
        }

        const currentBid = state.currentBid || 0;
        let minIncrement = 0.05;
        if (currentBid >= 1 && currentBid < 2) minIncrement = 0.10;
        else if (currentBid >= 2 && currentBid < 5) minIncrement = 0.20;
        else if (currentBid >= 5) minIncrement = 0.25;

        if (state.highestBidder) {
            const requiredBid = Math.round((currentBid + minIncrement) * 100) / 100;
            if (newBidAmount < requiredBid) {
                return res.status(400).json({ message: `Bid must be at least ₹${requiredBid} Cr` });
            }
        } else if (newBidAmount < currentBid) {
            return res.status(400).json({ message: `Bid must be at least Base Price (₹${currentBid})` });
        }

        if (team.remainingPurse < newBidAmount) {
            return res.status(400).json({ message: `Insufficient purse. You need ₹${newBidAmount} but have ₹${team.remainingPurse}` });
        }

        const atomicUpdate = await AuctionState.findOneAndUpdate(
            {
                _id: state._id,
                ...ctx.scopeFilter,
                status: 'ACTIVE',
                $or: [
                    { highestBidder: { $ne: null }, currentBid: { $lt: newBidAmount } },
                    { highestBidder: null, currentBid: { $lte: newBidAmount } }
                ]
            },
            {
                $set: {
                    currentBid: newBidAmount,
                    highestBidder: team.code,
                    timerEndsAt: new Date(Date.now() + 10000)
                },
                $push: {
                    bidHistory: {
                        $each: [{ team: team.code, amount: newBidAmount, timestamp: new Date() }],
                        $position: 0
                    }
                }
            },
            { new: true }
        );

        if (!atomicUpdate) {
            return res.status(400).json({ message: 'Bid rejected: Race condition or invalid amount' });
        }

        state = atomicUpdate;
        updateAuctionTimer(state.timerEndsAt, ctx.roomName, ctx.seasonId);

        const io = getIO();
        if (io) {
            const teams = await Team.find(ctx.scopeFilter);
            const populatedState = await populateCurrentPlayer(ctx, state);
            const payload = getStandardizedState(populatedState, teams, ctx);
            io.to(ctx.roomName).emit('auction:state', payload);
            io.to(ctx.roomName).emit('bidPlaced', { amount: newBidAmount });
        }

        res.json({ success: true, bid: newBidAmount });
    } catch (error) {
        handleControllerError(res, error);
    }
};

export const resolveAuctionTurn = async (triggeredByTimer = false, seasonIdParam = null, roomNameOverride = null) => {
    const session = await mongoose.startSession();
    session.startTransaction();
    try {
        let ctx;
        if (seasonIdParam) {
            ctx = await getSeasonContext(seasonIdParam);
            assertTournamentWritable(ctx.seasonDoc, TOURNAMENT_OPERATIONS.AUCTION_BID);
        } else {
            ctx = await resolveControllerContext({ user: {}, params: {}, body: {}, query: {} }, { allowLegacy: true });
        }

        const roomName = roomNameOverride || ctx.roomName;
        const { AuctionState, Player, Team } = ctx.models;
        let state = await getAuctionState(ctx);

        if (triggeredByTimer) {
            const now = new Date();
            if (!state.timerEndsAt || new Date(state.timerEndsAt) > now) {
                await session.abortTransaction();
                return;
            }
        }

        if (state.rtmState?.active) {
            await session.abortTransaction();
            return;
        }

        if ((state.status !== 'ACTIVE' && state.status !== 'RESOLVING') || !state.currentPlayer) {
            await session.abortTransaction();
            return;
        }

        const io = getIO();
        await populateCurrentPlayer(ctx, state);
        const rawPlayer = state.currentPlayer;
        const player = hydrateSeasonPlayer(rawPlayer);

        if (state.highestBidder) {
            const teamCode = state.highestBidder;
            const amount = state.currentBid;

            // Season 2+ RTM check before finalizing sale
            if (ctx.retentionSupported) {
                const rtmCheck = await openRtmOpportunityIfEligible(
                    ctx,
                    state,
                    rawPlayer,
                    player,
                    teamCode,
                    amount,
                    session
                );
                if (rtmCheck.rtmOpened) {
                    await session.commitTransaction();
                    updateAuctionTimer(null, roomName, ctx.seasonId);

                    if (io) {
                        io.to(roomName).emit('rtm:opportunity', {
                            rtmState: rtmCheck.rtmState,
                            player: rtmCheck.player
                        });
                        const teams = await Team.find(ctx.scopeFilter);
                        const standardizedState = getStandardizedState(rtmCheck.state, teams, ctx);
                        io.to(roomName).emit('auction:state', { ...standardizedState, timer: 0 });
                    }
                    return;
                }
            }

            const success = await AuctionState.findOneAndUpdate(
                { _id: state._id, ...ctx.scopeFilter, status: { $in: ['ACTIVE', 'RESOLVING'] }, currentPlayer: rawPlayer._id },
                { status: 'SOLD', timerEndsAt: null },
                { new: true, session }
            );

            if (!success) {
                await session.abortTransaction();
                return;
            }
            state = success;

            const teamDoc = await Team.findOne({ ...ctx.scopeFilter, code: teamCode }).session(session);
            if (!teamDoc) throw new Error('Winning team no longer exists');
            if (teamDoc.remainingPurse < amount) throw new Error('Insufficient purse for winning team');

            teamDoc.remainingPurse -= amount;
            teamDoc.squadSize += 1;
            if (player.country !== 'India') teamDoc.overseasCount += 1;
            teamDoc.totalSpent += amount;

            const playerDoc = await Player.findOne({ _id: rawPlayer._id, ...ctx.scopeFilter }).session(session);
            playerDoc.status = 'SOLD';
            playerDoc.soldPrice = amount;
            playerDoc.soldToTeam = teamCode;
            await playerDoc.save({ session });

            teamDoc.playersBought.push(playerDoc._id);
            await teamDoc.save({ session });

            await session.commitTransaction();
            updateAuctionTimer(null, roomName, ctx.seasonId);

            if (io) {
                io.to(roomName).emit('playerSold', {
                    player,
                    soldTo: { id: teamCode, name: teamDoc.name, logo: teamDoc.logo },
                    price: amount,
                    isSold: true
                });
                const teams = await Team.find(ctx.scopeFilter);
                const standardizedState = getStandardizedState(state, teams, ctx);
                io.to(roomName).emit('auction:state', { ...standardizedState, timer: 0 });
            }
        } else {
            const success = await AuctionState.findOneAndUpdate(
                { _id: state._id, ...ctx.scopeFilter, status: { $in: ['ACTIVE', 'RESOLVING'] }, currentPlayer: rawPlayer._id },
                { status: 'UNSOLD', timerEndsAt: null },
                { new: true, session }
            );

            if (!success) {
                await session.abortTransaction();
                return;
            }
            state = success;

            const playerDoc = await Player.findOne({ _id: rawPlayer._id, ...ctx.scopeFilter }).session(session);
            playerDoc.status = 'UNSOLD';
            await playerDoc.save({ session });

            await session.commitTransaction();
            updateAuctionTimer(null, roomName, ctx.seasonId);

            if (io) {
                io.to(roomName).emit('playerSold', { player, soldTo: null });
                const teams = await Team.find(ctx.scopeFilter);
                const standardizedState = getStandardizedState(state, teams, ctx);
                io.to(roomName).emit('auction:state', { ...standardizedState, timer: 0 });
            }
        }
    } catch (error) {
        console.error('Error resolving turn:', error);
        await session.abortTransaction();
    } finally {
        session.endSession();
    }
};

export const requeueUnsoldPlayer = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.AUCTION_BID });
        const { Player } = ctx.models;
        const { playerId } = req.body;
        if (!playerId) return res.status(400).json({ message: 'Player ID required' });

        const player = await Player.findOne({ _id: playerId, ...ctx.scopeFilter });
        if (!player) return res.status(404).json({ message: 'Player not found' });

        if (player.status !== 'UNSOLD') {
            return res.status(400).json({ message: `Player status is ${player.status}, must be UNSOLD` });
        }

        player.status = 'AVAILABLE';
        await player.save();

        const hydrated = hydrateSeasonPlayer(
            ctx.isSeasonOne ? player : await player.populate('masterPlayerId')
        );
        res.json({ success: true, message: `Player ${hydrated.name} added back to queue` });
    } catch (error) {
        handleControllerError(res, error);
    }
};

export const toggleTrading = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.TRADE });
        const state = await getAuctionState(ctx);
        state.isTradingOpen = !state.isTradingOpen;
        await state.save();

        const io = getIO();
        if (io) {
            io.to(ctx.roomName).emit('trading:status', { isOpen: state.isTradingOpen });
        }

        res.json({ success: true, isTradingOpen: state.isTradingOpen });
    } catch (error) {
        handleControllerError(res, error);
    }
};
