import { getIO } from '../socketHandler.js';
import {
    resolveControllerContext,
    SeasonContextError
} from '../utils/seasonContext.js';
import {
    TOURNAMENT_OPERATIONS,
    TournamentPolicyError
} from '../utils/tournamentPolicy.js';
import {
    TradeError,
    createTradeProposal,
    counterTradeProposal,
    respondToTradeProposal,
    cancelTradeProposal,
    adminCancelTradeProposal,
    listCompletedTrades,
    listTeamProposals,
    getAdminTradeMonitorData
} from '../services/tradeService.js';

function handleControllerError(res, error) {
    if (
        error instanceof TradeError ||
        error instanceof SeasonContextError ||
        error instanceof TournamentPolicyError
    ) {
        return res.status(error.statusCode).json({
            message: error.message,
            ...(error.details ? { details: error.details } : {})
        });
    }
    console.error('[TradeController Error]', error);
    return res.status(500).json({ message: error.message || 'Internal Server Error' });
}

export const getCompletedTrades = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.READ });
        const result = await listCompletedTrades({
            ctx,
            page: req.query.page,
            limit: req.query.limit,
            teamCode: req.query.teamCode
        });

        res.setHeader('X-Total-Count', String(result.total));
        if (req.query.paginated === '1' || req.query.paginated === 'true') {
            return res.json(result);
        }
        return res.json(result.trades);
    } catch (error) {
        handleControllerError(res, error);
    }
};

export const createProposal = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.TRADE });
        const {
            receiverTeamId,
            offerPlayerIds,
            requestPlayerIds,
            purseAdjustment,
            note,
            expiresAt
        } = req.body || {};

        const result = await createTradeProposal({
            reqOrCtx: ctx,
            actorUser: req.user,
            senderTeamCode: req.user?.teamCode,
            receiverTeamId,
            offerPlayerIds,
            requestPlayerIds,
            purseAdjustment,
            note,
            expiresAt,
            deps: { io: getIO() }
        });

        res.status(201).json(result.trade);
    } catch (error) {
        handleControllerError(res, error);
    }
};

export const getProposals = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.READ });
        const requestedCode = String(req.user?.teamCode || req.params?.teamId || '').toUpperCase();
        if (!requestedCode) {
            return res.status(403).json({ message: 'Team context is required to view trade proposals.' });
        }

        const result = await listTeamProposals({
            ctx,
            teamCode: requestedCode,
            page: req.query.page,
            limit: req.query.limit,
            status: req.query.status
        });

        res.json(result);
    } catch (error) {
        handleControllerError(res, error);
    }
};

export const updateProposalStatus = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.TRADE });
        const { proposalId } = req.params;
        const { status, expectedVersion } = req.body || {};

        const updatedTrade = await respondToTradeProposal({
            reqOrCtx: ctx,
            actorUser: req.user,
            proposalId,
            status,
            expectedVersion,
            deps: { io: getIO() }
        });

        res.json(updatedTrade);
    } catch (error) {
        handleControllerError(res, error);
    }
};

export const counterProposal = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.TRADE });
        const { proposalId } = req.params;
        const {
            offerPlayerIds,
            requestPlayerIds,
            purseAdjustment,
            note,
            expectedVersion
        } = req.body || {};

        const countered = await counterTradeProposal({
            reqOrCtx: ctx,
            actorUser: req.user,
            proposalId,
            offerPlayerIds,
            requestPlayerIds,
            purseAdjustment,
            note,
            expectedVersion,
            deps: { io: getIO() }
        });

        res.status(201).json(countered);
    } catch (error) {
        handleControllerError(res, error);
    }
};

export const cancelProposal = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.TRADE });
        const { proposalId } = req.params;
        const { reason } = req.body || {};

        const cancelled = await cancelTradeProposal({
            reqOrCtx: ctx,
            actorUser: req.user,
            proposalId,
            reason,
            deps: { io: getIO() }
        });

        res.json(cancelled);
    } catch (error) {
        handleControllerError(res, error);
    }
};

export const getAdminTrades = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.READ });
        const data = await getAdminTradeMonitorData({
            ctx,
            status: req.query.status,
            teamCode: req.query.teamCode,
            page: req.query.page,
            limit: req.query.limit
        });
        res.json(data);
    } catch (error) {
        handleControllerError(res, error);
    }
};

export const adminCancelProposal = async (req, res) => {
    try {
        const ctx = await resolveControllerContext(req, { operation: TOURNAMENT_OPERATIONS.TRADE });
        const { proposalId } = req.params;
        const { reason } = req.body || {};

        const cancelled = await adminCancelTradeProposal({
            reqOrCtx: ctx,
            actorUser: req.user,
            proposalId,
            reason,
            deps: { io: getIO() }
        });

        res.json(cancelled);
    } catch (error) {
        handleControllerError(res, error);
    }
};
