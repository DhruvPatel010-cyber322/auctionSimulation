import {
    hydrateSeasonPlayer,
    resolveControllerContext,
    SeasonContextError
} from '../utils/seasonContext.js';
import {
    TOURNAMENT_OPERATIONS,
    TournamentPolicyError
} from '../utils/tournamentPolicy.js';

function handleTradeError(res, error, fallbackMsg) {
    if (error instanceof SeasonContextError || error instanceof TournamentPolicyError) {
        return res.status(error.statusCode).json({ message: error.message });
    }
    console.error(fallbackMsg, error);
    return res.status(500).json({ message: fallbackMsg, error: error.message });
}

const getIsTradingOpen = async (ctx) => {
    const { AuctionState } = ctx.models;
    const state = await AuctionState.findOne(ctx.scopeFilter);
    return state ? state.isTradingOpen : false;
};

function populateTradePlayers(query, isSeasonOne) {
    if (isSeasonOne) {
        return query
            .populate('offerPlayers', 'name basePrice soldPrice isOverseas role image')
            .populate('requestPlayers', 'name basePrice soldPrice isOverseas role image');
    }
    return query
        .populate({ path: 'offerPlayers', populate: { path: 'masterPlayerId' } })
        .populate({ path: 'requestPlayers', populate: { path: 'masterPlayerId' } });
}

function hydrateTradeDoc(trade, isSeasonOne) {
    if (isSeasonOne || !trade) return trade;
    const obj = trade.toObject ? trade.toObject() : { ...trade };
    obj.offerPlayers = (obj.offerPlayers || []).map(hydrateSeasonPlayer);
    obj.requestPlayers = (obj.requestPlayers || []).map(hydrateSeasonPlayer);
    return obj;
}

export const getCompletedTrades = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.READ });
        const { Trade } = ctx.models;
        const query = Trade.find({ ...ctx.scopeFilter, status: 'ACCEPTED' })
            .populate('senderTeam', 'name code logo')
            .populate('receiverTeam', 'name code logo')
            .sort({ updatedAt: -1 });

        const completedProposals = await populateTradePlayers(query, ctx.isSeasonOne);
        res.json(completedProposals.map(t => hydrateTradeDoc(t, ctx.isSeasonOne)));
    } catch (error) {
        handleTradeError(res, error, 'Server error fetching completed trades');
    }
};

export const createProposal = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.TRADE });
        const { Trade, Team, Player } = ctx.models;

        const isOpen = await getIsTradingOpen(ctx);
        if (!isOpen) {
            return res.status(403).json({ message: 'Trading window is currently closed.' });
        }

        const { receiverTeamId, offerPlayerIds, requestPlayerIds } = req.body;
        const senderTeamCode = req.user.teamCode;

        if (!senderTeamCode) {
            return res.status(403).json({ message: 'Team selection required to propose trades.' });
        }

        const senderTeam = await Team.findOne({ ...ctx.scopeFilter, code: senderTeamCode });
        if (!senderTeam) return res.status(404).json({ message: 'Sender team not found' });

        if (senderTeam._id.toString() === receiverTeamId) {
            return res.status(400).json({ message: 'Cannot trade with yourself' });
        }

        if ((!offerPlayerIds || offerPlayerIds.length === 0) && (!requestPlayerIds || requestPlayerIds.length === 0)) {
            return res.status(400).json({ message: 'Must provide at least one player to offer or request' });
        }

        const offerQuery = offerPlayerIds?.length > 0 ? Player.find({ ...ctx.scopeFilter, _id: { $in: offerPlayerIds } }) : null;
        const requestQuery = requestPlayerIds?.length > 0 ? Player.find({ ...ctx.scopeFilter, _id: { $in: requestPlayerIds } }) : null;

        const offerRaw = offerQuery ? (ctx.isSeasonOne ? await offerQuery : await offerQuery.populate('masterPlayerId')) : [];
        const requestRaw = requestQuery ? (ctx.isSeasonOne ? await requestQuery : await requestQuery.populate('masterPlayerId')) : [];

        const offerPlayers = offerRaw.map(p => hydrateSeasonPlayer(p));
        const requestPlayers = requestRaw.map(p => hydrateSeasonPlayer(p));

        if (offerPlayers.length !== (offerPlayerIds?.length || 0) || requestPlayers.length !== (requestPlayerIds?.length || 0)) {
            return res.status(400).json({ message: 'Some players not found' });
        }

        const invalidOffer = offerPlayers.filter(p => p.soldToTeam !== senderTeam.code);
        if (invalidOffer.length > 0) {
            return res.status(400).json({ message: `Ownership Error: You do not own ${invalidOffer.map(p => p.name).join(', ')}.` });
        }

        const receiverTeam = await Team.findOne({ ...ctx.scopeFilter, _id: receiverTeamId });
        if (!receiverTeam) return res.status(404).json({ message: 'Receiver team not found' });

        const invalidRequest = requestPlayers.filter(p => p.soldToTeam !== receiverTeam.code);
        if (invalidRequest.length > 0) {
            return res.status(400).json({ message: `Ownership Error: Target team does not own ${invalidRequest.map(p => p.name).join(', ')}.` });
        }

        const allInvolvedPlayerIds = [...(offerPlayerIds || []), ...(requestPlayerIds || [])];
        const pendingQuery = Trade.findOne({
            ...ctx.scopeFilter,
            status: 'PENDING',
            $or: [
                { offerPlayers: { $in: allInvolvedPlayerIds } },
                { requestPlayers: { $in: allInvolvedPlayerIds } }
            ]
        });
        const playerInPendingTrade = await populateTradePlayers(pendingQuery, ctx.isSeasonOne);

        if (playerInPendingTrade) {
            const hydratedPending = hydrateTradeDoc(playerInPendingTrade, ctx.isSeasonOne);
            const conflictingPlayers = [];
            const checkPlayers = (players) => {
                players.forEach(p => {
                    if (allInvolvedPlayerIds.includes(p._id.toString())) {
                        conflictingPlayers.push(p.name);
                    }
                });
            };
            if (hydratedPending.offerPlayers) checkPlayers(hydratedPending.offerPlayers);
            if (hydratedPending.requestPlayers) checkPlayers(hydratedPending.requestPlayers);

            return res.status(400).json({
                message: `Trade rejected: ${[...new Set(conflictingPlayers)].join(', ')} ${conflictingPlayers.length > 1 ? 'are' : 'is'} already involved in an active pending trade proposal.`
            });
        }

        const senderSizeChange = requestPlayers.length - offerPlayers.length;
        const receiverSizeChange = offerPlayers.length - requestPlayers.length;

        if (senderTeam.squadSize + senderSizeChange > 25) {
            return res.status(400).json({ message: `Limit Exceeded: Your squad size would reach ${senderTeam.squadSize + senderSizeChange} (Limit: 25).` });
        }
        if (receiverTeam.squadSize + receiverSizeChange > 25) {
            return res.status(400).json({ message: `Limit Exceeded: Target team squad size would reach ${receiverTeam.squadSize + receiverSizeChange} (Limit: 25).` });
        }

        const offerOverseasCount = offerPlayers.filter(p => p.isOverseas).length;
        const requestOverseasCount = requestPlayers.filter(p => p.isOverseas).length;
        const senderOverseasChange = requestOverseasCount - offerOverseasCount;
        const receiverOverseasChange = offerOverseasCount - requestOverseasCount;

        if (senderTeam.overseasCount + senderOverseasChange > 8) {
            return res.status(400).json({ message: `Limit Exceeded: Your overseas players would reach ${senderTeam.overseasCount + senderOverseasChange} (Limit: 8).` });
        }
        if (receiverTeam.overseasCount + receiverOverseasChange > 8) {
            return res.status(400).json({ message: `Limit Exceeded: Target team overseas players would reach ${receiverTeam.overseasCount + receiverOverseasChange} (Limit: 8).` });
        }

        const existingTrade = await Trade.findOne({
            ...ctx.scopeFilter,
            senderTeam: senderTeam._id,
            receiverTeam: receiverTeam._id,
            offerPlayers: { $size: (offerPlayerIds || []).length, $all: offerPlayerIds || [] },
            requestPlayers: { $size: (requestPlayerIds || []).length, $all: requestPlayerIds || [] },
            status: 'PENDING'
        });

        if (existingTrade) {
            return res.status(400).json({ message: 'An identical exact trade proposal is already pending' });
        }

        const tradeData = {
            senderTeam: senderTeam._id,
            receiverTeam: receiverTeam._id,
            offerPlayers: offerPlayerIds || [],
            requestPlayers: requestPlayerIds || []
        };
        if (!ctx.isSeasonOne) {
            tradeData.seasonId = ctx.seasonId;
            tradeData.tournamentId = ctx.parentTournamentId;
            tradeData.season = ctx.seasonNumber ?? ctx.season;
        }

        const trade = new Trade(tradeData);
        await trade.save();

        res.status(201).json({ message: 'Trade proposal created successfully', trade });
    } catch (error) {
        handleTradeError(res, error, 'Server error creating trade proposal');
    }
};

export const getProposals = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.READ });
        const { Trade, Team } = ctx.models;

        const teamCode = req.user.teamCode;
        if (!teamCode) {
            return res.status(403).json({ message: 'Team selection required to view trade proposals.' });
        }
        const team = await Team.findOne({ ...ctx.scopeFilter, code: teamCode });
        if (!team) return res.status(404).json({ message: 'Team not found' });

        const sentQuery = Trade.find({ ...ctx.scopeFilter, senderTeam: team._id })
            .populate('receiverTeam', 'name code')
            .sort({ createdAt: -1 });
        const receivedQuery = Trade.find({ ...ctx.scopeFilter, receiverTeam: team._id })
            .populate('senderTeam', 'name code')
            .sort({ createdAt: -1 });

        const sentProposals = await populateTradePlayers(sentQuery, ctx.isSeasonOne);
        const receivedProposals = await populateTradePlayers(receivedQuery, ctx.isSeasonOne);

        res.json({
            sent: sentProposals.map(t => hydrateTradeDoc(t, ctx.isSeasonOne)),
            received: receivedProposals.map(t => hydrateTradeDoc(t, ctx.isSeasonOne))
        });
    } catch (error) {
        handleTradeError(res, error, 'Server error fetching trade proposals');
    }
};

export const updateProposalStatus = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.TRADE });
        const { Trade, Team, Player } = ctx.models;

        const isOpen = await getIsTradingOpen(ctx);
        if (!isOpen) {
            return res.status(403).json({ message: 'Trading window is currently closed.' });
        }

        const { proposalId } = req.params;
        const { status } = req.body;
        const teamCode = req.user.teamCode;
        if (!teamCode) {
            return res.status(403).json({ message: 'Team selection required to respond to trades.' });
        }

        if (!['ACCEPTED', 'REJECTED'].includes(status)) {
            return res.status(400).json({ message: 'Invalid status' });
        }

        const currentTeam = await Team.findOne({ ...ctx.scopeFilter, code: teamCode });
        if (!currentTeam) return res.status(404).json({ message: 'Team not found' });

        const tradeQuery = Trade.findOne({ _id: proposalId, ...ctx.scopeFilter })
            .populate('senderTeam')
            .populate('receiverTeam');
        const trade = await populateTradePlayers(tradeQuery, ctx.isSeasonOne);

        if (!trade) return res.status(404).json({ message: 'Trade proposal not found' });

        if (!trade.senderTeam || !trade.receiverTeam) {
            return res.status(400).json({ message: 'Incomplete trade data: One or more teams involved no longer exist.' });
        }

        if (trade.status !== 'PENDING') {
            return res.status(400).json({ message: `Trade is already ${trade.status}` });
        }

        if (trade.receiverTeam._id.toString() !== currentTeam._id.toString()) {
            return res.status(403).json({ message: 'Only the receiving team can accept or reject this proposal' });
        }

        if (status === 'REJECTED') {
            trade.status = 'REJECTED';
            await trade.save();
            return res.json({ message: 'Trade rejected', trade });
        }

        const sender = trade.senderTeam;
        const receiver = trade.receiverTeam;

        const rawOffer = (trade.offerPlayers || []).filter(p => p !== null);
        const rawRequest = (trade.requestPlayers || []).filter(p => p !== null);

        if (rawOffer.length !== (trade.offerPlayers?.length || 0) || rawRequest.length !== (trade.requestPlayers?.length || 0)) {
            return res.status(400).json({ message: 'One or more players in this trade proposal no longer exist in the database.' });
        }

        const offerPlayers = rawOffer.map(p => hydrateSeasonPlayer(p));
        const requestPlayers = rawRequest.map(p => hydrateSeasonPlayer(p));

        const senderSizeChange = requestPlayers.length - offerPlayers.length;
        const receiverSizeChange = offerPlayers.length - requestPlayers.length;

        if (sender.squadSize + senderSizeChange > 25) {
            return res.status(400).json({ message: `Limit Exceeded: Sender team squad size would reach ${sender.squadSize + senderSizeChange} (Limit: 25).` });
        }
        if (receiver.squadSize + receiverSizeChange > 25) {
            return res.status(400).json({ message: `Limit Exceeded: Your squad size would reach ${receiver.squadSize + receiverSizeChange} (Limit: 25).` });
        }

        const offerOverseasCount = offerPlayers.filter(p => p.isOverseas).length;
        const requestOverseasCount = requestPlayers.filter(p => p.isOverseas).length;
        const senderOverseasChange = requestOverseasCount - offerOverseasCount;
        const receiverOverseasChange = offerOverseasCount - requestOverseasCount;

        if (sender.overseasCount + senderOverseasChange > 8) {
            return res.status(400).json({ message: `Limit Exceeded: Sender team overseas players would reach ${sender.overseasCount + senderOverseasChange} (Limit: 8).` });
        }
        if (receiver.overseasCount + receiverOverseasChange > 8) {
            return res.status(400).json({ message: `Limit Exceeded: Your overseas players would reach ${receiver.overseasCount + receiverOverseasChange} (Limit: 8).` });
        }

        const offerIds = rawOffer.map(p => p._id.toString());
        const requestIds = rawRequest.map(p => p._id.toString());

        for (const p of rawOffer) {
            p.soldToTeam = receiver.code;
            p.soldPrice = -1;
            await p.save();
        }
        for (const p of rawRequest) {
            p.soldToTeam = sender.code;
            p.soldPrice = -1;
            await p.save();
        }

        sender.overseasCount += senderOverseasChange;
        sender.squadSize += senderSizeChange;
        sender.playersBought = sender.playersBought.filter(pId => !offerIds.includes(pId.toString()));
        for (const id of requestIds) sender.playersBought.push(id);
        sender.playing11 = [];
        sender.captain = null;
        sender.viceCaptain = null;

        receiver.overseasCount += receiverOverseasChange;
        receiver.squadSize += receiverSizeChange;
        receiver.playersBought = receiver.playersBought.filter(pId => !requestIds.includes(pId.toString()));
        for (const id of offerIds) receiver.playersBought.push(id);
        receiver.playing11 = [];
        receiver.captain = null;
        receiver.viceCaptain = null;

        await sender.save();
        await receiver.save();

        const allAffectedPlayerIds = [
            ...(sender.playersBought || []).filter(Boolean).map(id => id.toString()),
            ...(receiver.playersBought || []).filter(Boolean).map(id => id.toString())
        ];
        const uniqueAffectedIds = [...new Set([...allAffectedPlayerIds, ...offerIds, ...requestIds])];

        if (uniqueAffectedIds.length > 0) {
            await Player.updateMany(
                { ...ctx.scopeFilter, _id: { $in: uniqueAffectedIds } },
                { $set: { isInPlaying11: false, isCaptain: false, isViceCaptain: false } }
            );
        }

        trade.status = 'ACCEPTED';
        await trade.save();

        const allInvolvedIds = [...rawOffer.map(p => p._id), ...rawRequest.map(p => p._id)];
        await Trade.updateMany({
            ...ctx.scopeFilter,
            status: 'PENDING',
            _id: { $ne: trade._id },
            $or: [
                { offerPlayers: { $in: allInvolvedIds } },
                { requestPlayers: { $in: allInvolvedIds } }
            ]
        }, { status: 'REJECTED' });

        res.json({ message: 'Trade completed successfully', trade });
    } catch (error) {
        handleTradeError(res, error, 'Server error updating trade status');
    }
};
