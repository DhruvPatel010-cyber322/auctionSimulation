import mongoose from 'mongoose';
import Tournament from '../models/Tournament.js';
import Season from '../models/Season.js';
import SeasonTeam from '../models/SeasonTeam.js';
import SeasonPlayer from '../models/SeasonPlayer.js';
import SeasonAuctionState from '../models/SeasonAuctionState.js';
import SeasonTrade from '../models/SeasonTrade.js';
import SeasonUserInteraction from '../models/SeasonUserInteraction.js';
import TournamentUser from '../models/TournamentUser.js';
import PlayerReplacement from '../models/PlayerReplacement.js';
import {
    resolveAcquisitionConfig,
    resolveTransitionDurationSeconds,
    resolveRtmDecisionDurationSeconds
} from '../utils/acquisitionConfig.js';
import { TOURNAMENT_STATUSES, SEASON_PHASES } from '../utils/tournamentPolicy.js';
import { updateAuctionTimer, setRoomResetGeneration } from '../socketHandler.js';

export class SeasonResetError extends Error {
    constructor(message, statusCode = 400, code = 'SEASON_RESET_ERROR', details = {}) {
        super(message);
        this.name = 'SeasonResetError';
        this.statusCode = statusCode;
        this.code = code;
        this.details = details;
    }
}

function isTransactionUnsupportedError(err) {
    const msg = err?.message || '';
    return (
        err?.code === 20 ||
        err?.codeName === 'IllegalOperation' ||
        msg.includes('Transaction numbers are only allowed on a replica set') ||
        msg.includes('replica set')
    );
}

function getExpectedSeasonLabel(seasonDoc) {
    const num = Number(seasonDoc?.seasonNumber ?? seasonDoc?.season ?? 1);
    return seasonDoc?.seasonName && String(seasonDoc.seasonName).trim()
        ? String(seasonDoc.seasonName).trim()
        : `Season ${num}`;
}

function buildEmptyRtmState(rtmDurationSeconds = 30) {
    return {
        active: false,
        phase: 'NONE',
        processing: false,
        txId: null,
        rtmAppliedTxId: null,
        playerId: null,
        formerTeamId: null,
        formerTeamCode: null,
        highestBidderTeamId: null,
        highestBidderCode: null,
        originalBid: null,
        counterBidAmount: null,
        finalPrice: null,
        winnerTeamCode: null,
        rtmCardConsumed: false,
        decisionDurationSeconds: rtmDurationSeconds,
        stageStartedAt: null,
        decisionEndsAt: null,
        roundVersion: 0,
        startedAt: null,
        completedAt: null,
        decisionHistory: []
    };
}

function buildEmptySetState() {
    return {
        active: false,
        status: 'IDLE',
        currentSetNumber: null,
        currentSetName: null,
        startedAt: null,
        completedAt: null,
        totalPlayersInSet: 0,
        processedPlayersCount: 0,
        soldCount: 0,
        unsoldCount: 0,
        remainingPlayersCount: 0,
        processedPlayerIds: [],
        completedResults: [],
        lastResult: {},
        transitionEndsAt: null,
        remainingTransitionTime: null,
        pausedFromPhase: null,
        bidDurationSeconds: null,
        transitionDurationSeconds: null,
        rtmDurationSeconds: null
    };
}

function assertAdminActor(adminUser) {
    if (!adminUser || String(adminUser.role || '').toLowerCase() !== 'admin' || !adminUser.userId) {
        throw new SeasonResetError('Admin authorization is required.', 403, 'ADMIN_ACCESS_REQUIRED');
    }
}

async function findDependentLaterSeasons(seasonDoc, SeasonModel) {
    if (!seasonDoc) return [];
    const conditions = [{ previousSeasonId: seasonDoc._id }];
    if (seasonDoc.nextSeasonId) {
        conditions.push({ _id: seasonDoc.nextSeasonId });
    }
    if (seasonDoc.tournamentId) {
        conditions.push({
            tournamentId: seasonDoc.tournamentId,
            seasonNumber: { $gt: Number(seasonDoc.seasonNumber || 1) }
        });
    }
    const deps = await SeasonModel.find({
        _id: { $ne: seasonDoc._id },
        $or: conditions
    })
        .select('_id tournamentId seasonNumber seasonName status seasonPhase previousSeasonId')
        .lean();

    // Only keep actual dependents: linked via previousSeasonId/nextSeasonId OR strictly higher season inside same parent
    return deps.filter(
        (d) =>
            String(d.previousSeasonId || '') === String(seasonDoc._id) ||
            String(d._id) === String(seasonDoc.nextSeasonId || '') ||
            (String(d.tournamentId || '') === String(seasonDoc.tournamentId || '') &&
                Number(d.seasonNumber || 0) > Number(seasonDoc.seasonNumber || 0))
    );
}

/**
 * Computes hard eligibility blockers for both test designation and reset execution.
 * Never infers test status from tournament or season names.
 */
export async function evaluateSeasonResetEligibility(seasonDoc, deps = {}) {
    const SeasonModel = deps.Season || Season;
    const blockers = [];
    const hardPermanentBlockers = [];

    if (!seasonDoc) {
        return {
            eligibleToDesignateTest: false,
            eligibleToReset: false,
            permanentlyBlocked: true,
            blockers: ['Season not found.'],
            hardPermanentBlockers: ['Season not found.'],
            dependentSeasons: []
        };
    }

    if (seasonDoc.isDefaultLegacy || seasonDoc.usesLegacyCollections) {
        const msg = 'Legacy seasons (including historical EPL-2026 Season 1) are permanently protected and can never be designated for testing or reset.';
        blockers.push(msg);
        hardPermanentBlockers.push(msg);
    }

    const status = String(seasonDoc.status || '').toUpperCase();
    const phase = String(seasonDoc.seasonPhase || '').toUpperCase();
    if (
        status === TOURNAMENT_STATUSES.CLOSED ||
        status === TOURNAMENT_STATUSES.ARCHIVED ||
        phase === SEASON_PHASES.SEASON_ENDED
    ) {
        const msg = 'Completed historical (CLOSED / ARCHIVED / SEASON_ENDED) seasons are permanently protected and cannot be reset.';
        blockers.push(msg);
        hardPermanentBlockers.push(msg);
    }

    const dependentSeasons = await findDependentLaterSeasons(seasonDoc, SeasonModel);
    if (dependentSeasons.length > 0) {
        const labels = dependentSeasons
            .map((d) => `${d.seasonName || `Season ${d.seasonNumber}`}`)
            .join(', ');
        blockers.push(`Later dependent season(s) exist (${labels}). Resetting an earlier season is blocked to protect retention/RTM history.`);
    }

    const eligibleToDesignateTest =
        hardPermanentBlockers.length === 0 && dependentSeasons.length === 0 && !seasonDoc.resetInProgress;

    if (!seasonDoc.isTestSeason) {
        blockers.push('This season is not explicitly designated as a TEST season. Designate it first before resetting.');
    }

    if (seasonDoc.resetInProgress) {
        blockers.push('A reset operation is already in progress for this season.');
    }

    return {
        eligibleToDesignateTest,
        eligibleToReset: blockers.length === 0,
        permanentlyBlocked: hardPermanentBlockers.length > 0,
        blockers,
        hardPermanentBlockers,
        dependentSeasons: dependentSeasons.map((d) => ({
            _id: String(d._id),
            seasonNumber: d.seasonNumber,
            seasonName: d.seasonName || `Season ${d.seasonNumber}`,
            status: d.status
        }))
    };
}

/**
 * Protected admin endpoint logic to explicitly mark/unmark an eligible non-legacy,
 * non-historical season as a TEST season. Requires exact season name confirmation when enabling.
 */
export async function updateSeasonTestDesignation(seasonId, enabled, adminUser, options = {}, deps = {}) {
    assertAdminActor(adminUser);
    const SeasonModel = deps.Season || Season;

    if (!seasonId || !mongoose.Types.ObjectId.isValid(String(seasonId))) {
        throw new SeasonResetError('Valid seasonId is required.', 400, 'INVALID_SEASON_ID');
    }

    const seasonDoc = await SeasonModel.findById(seasonId);
    if (!seasonDoc) {
        throw new SeasonResetError('Season not found.', 404, 'SEASON_NOT_FOUND');
    }

    const shouldEnable = Boolean(enabled);
    if (shouldEnable) {
        const eligibility = await evaluateSeasonResetEligibility(seasonDoc, { Season: SeasonModel });
        if (eligibility.permanentlyBlocked) {
            throw new SeasonResetError(eligibility.hardPermanentBlockers[0], 403, 'PERMANENTLY_PROTECTED', {
                blockers: eligibility.blockers
            });
        }
        if (eligibility.dependentSeasons.length > 0) {
            throw new SeasonResetError(
                'Cannot designate a season with later dependent seasons as a resettable TEST season.',
                409,
                'DEPENDENT_SEASONS_EXIST',
                { dependentSeasons: eligibility.dependentSeasons }
            );
        }

        const expectedName = getExpectedSeasonLabel(seasonDoc);
        const providedName = String(options.confirmSeasonName || '').trim();
        if (providedName !== expectedName) {
            throw new SeasonResetError(
                `Exact season name confirmation required. Type "${expectedName}" to designate this season for testing.`,
                400,
                'CONFIRMATION_MISMATCH'
            );
        }
    }

    if (seasonDoc.resetInProgress) {
        throw new SeasonResetError('Cannot change test designation while a reset is in progress.', 409, 'RESET_IN_PROGRESS');
    }

    const now = new Date();
    const before = { isTestSeason: Boolean(seasonDoc.isTestSeason) };
    const after = { isTestSeason: shouldEnable };
    const reasonText =
        (options.reason && String(options.reason).trim()) ||
        (shouldEnable
            ? `Explicitly designated "${getExpectedSeasonLabel(seasonDoc)}" as a resettable TEST season`
            : `Removed TEST season designation from "${getExpectedSeasonLabel(seasonDoc)}"`);

    const updated = await SeasonModel.findByIdAndUpdate(
        seasonDoc._id,
        {
            $set: {
                isTestSeason: shouldEnable,
                testDesignatedAt: shouldEnable ? now : null,
                testDesignatedBy: shouldEnable ? adminUser.userId : null
            },
            $push: {
                auditLog: {
                    adminId: adminUser.userId,
                    operation: shouldEnable ? 'DESIGNATE_TEST_SEASON' : 'REVOKE_TEST_SEASON',
                    reason: reasonText,
                    affectedCollection: 'Season',
                    affectedIds: [String(seasonDoc._id)],
                    before,
                    after,
                    timestamp: now
                }
            }
        },
        { new: true }
    );

    return {
        season: updated,
        isTestSeason: Boolean(updated.isTestSeason)
    };
}

/**
 * Generates a read-only preview of all records that would be reset vs preserved.
 */
export async function getSeasonResetPreview(seasonId, adminUser, deps = {}) {
    assertAdminActor(adminUser);
    const TournamentModel = deps.Tournament || Tournament;
    const SeasonModel = deps.Season || Season;
    const SeasonTeamModel = deps.SeasonTeam || SeasonTeam;
    const SeasonPlayerModel = deps.SeasonPlayer || SeasonPlayer;
    const SeasonAuctionStateModel = deps.SeasonAuctionState || SeasonAuctionState;
    const SeasonTradeModel = deps.SeasonTrade || SeasonTrade;
    const SeasonUserInteractionModel = deps.SeasonUserInteraction || SeasonUserInteraction;
    const TournamentUserModel = deps.TournamentUser || TournamentUser;
    const PlayerReplacementModel = deps.PlayerReplacement || PlayerReplacement;

    if (!seasonId || !mongoose.Types.ObjectId.isValid(String(seasonId))) {
        throw new SeasonResetError('Valid seasonId is required.', 400, 'INVALID_SEASON_ID');
    }

    const seasonDoc = await SeasonModel.findById(seasonId).lean();
    if (!seasonDoc) {
        throw new SeasonResetError('Season not found.', 404, 'SEASON_NOT_FOUND');
    }

    const parentTournament = seasonDoc.tournamentId
        ? await TournamentModel.findById(seasonDoc.tournamentId).select('_id name config').lean()
        : null;

    const eligibility = await evaluateSeasonResetEligibility(seasonDoc, { Season: SeasonModel });

    // Never query legacy singleton collections for preview counts
    if (seasonDoc.usesLegacyCollections || seasonDoc.isDefaultLegacy) {
        return {
            ...eligibility,
            exactConfirmationRequired: getExpectedSeasonLabel(seasonDoc),
            season: {
                _id: String(seasonDoc._id),
                seasonName: getExpectedSeasonLabel(seasonDoc),
                seasonNumber: Number(seasonDoc.seasonNumber || 1),
                status: seasonDoc.status,
                seasonPhase: seasonDoc.seasonPhase,
                isTestSeason: Boolean(seasonDoc.isTestSeason),
                isDefaultLegacy: Boolean(seasonDoc.isDefaultLegacy),
                usesLegacyCollections: Boolean(seasonDoc.usesLegacyCollections),
                resetGeneration: Number(seasonDoc.resetGeneration || 0),
                resetCount: Number(seasonDoc.resetCount || 0),
                lastResetAt: seasonDoc.lastResetAt || null,
                parentTournamentName: parentTournament?.name || null
            },
            affectedCounts: null,
            preservedSummary: null
        };
    }

    const sId = seasonDoc._id;
    const [
        players,
        teams,
        auctionState,
        trades,
        membershipsCount,
        interactionsCount,
        replacements
    ] = await Promise.all([
        SeasonPlayerModel.find({ seasonId: sId })
            .select('status isRetained hasBeenTraded points isInPlaying11 isCaptain isViceCaptain formerTeamCode rtmEligible')
            .lean(),
        SeasonTeamModel.find({ seasonId: sId })
            .select('code totalPurse remainingPurse squadSize totalSpent retentionSubmitted usedRtmCards totalPoints weeklyPoints playing11History')
            .lean(),
        SeasonAuctionStateModel.findOne({ seasonId: sId }).lean(),
        SeasonTradeModel.find({ seasonId: sId }).select('status').lean(),
        TournamentUserModel.countDocuments({ seasonId: sId }),
        SeasonUserInteractionModel.countDocuments({ seasonId: sId }),
        PlayerReplacementModel.find({ seasonId: sId }).select('status').lean()
    ]);

    const tradeStatusCounts = trades.reduce((acc, t) => {
        const key = String(t.status || 'UNKNOWN');
        acc[key] = (acc[key] || 0) + 1;
        return acc;
    }, {});

    const affectedCounts = {
        soldPlayers: players.filter((p) => p.status === 'SOLD').length,
        unsoldPlayers: players.filter((p) => p.status === 'UNSOLD').length,
        livePlayers: players.filter((p) => p.status === 'LIVE').length,
        replacedPlayers: players.filter((p) => p.status === 'REPLACED').length,
        retainedPlayers: players.filter((p) => p.status === 'RETAINED' || p.isRetained).length,
        tradedPlayers: players.filter((p) => p.hasBeenTraded).length,
        playersWithPoints: players.filter((p) => Number(p.points?.total || 0) !== 0).length,
        playersInPlayingXI: players.filter((p) => p.isInPlaying11 || p.isCaptain || p.isViceCaptain).length,
        teamsWithPurchases: teams.filter((t) => Number(t.squadSize || 0) > 0 || Number(t.totalSpent || 0) > 0).length,
        teamsWithRetentionSubmitted: teams.filter((t) => t.retentionSubmitted).length,
        teamsWithRtmUsed: teams.filter((t) => Number(t.usedRtmCards || 0) > 0).length,
        teamsWithPoints: teams.filter((t) => Number(t.totalPoints || 0) !== 0 || (t.weeklyPoints?.length || 0) > 0).length,
        tradeProposals: trades.length,
        tradeStatusCounts,
        replacementsCount: replacements.length,
        pendingReplacementsCount: replacements.filter((r) => r.status === 'PENDING').length,
        auctionBidsCount: Array.isArray(auctionState?.bidHistory) ? auctionState.bidHistory.length : 0,
        auctionActive: Boolean(auctionState && auctionState.status && auctionState.status !== 'WAITING'),
        auctionStatus: auctionState?.status || 'WAITING',
        rtmPending: Boolean(auctionState?.rtmState?.active),
        setStateActive: Boolean(auctionState?.setState?.active),
        weekDataCount: Array.isArray(seasonDoc.weekData) ? seasonDoc.weekData.length : 0,
        finalizedWeeksCount: Array.isArray(seasonDoc.weekData)
            ? seasonDoc.weekData.filter((w) => w.isFinalized).length
            : 0,
        userInteractionsCount: interactionsCount
    };

    const seasonNumber = Number(seasonDoc.seasonNumber || 1);
    const preservedSummary = {
        parentTournamentName: parentTournament?.name || null,
        seasonId: String(seasonDoc._id),
        seasonNumber,
        teamCount: teams.length,
        membershipsCount,
        playerPoolCount: players.length,
        formerEligibleCount: players.filter((p) => Boolean(p.formerTeamCode)).length,
        rtmEligiblePlayersCount: players.filter((p) => Boolean(p.rtmEligible)).length,
        retentionConfig: seasonDoc.retentionConfig || null,
        auctionConfig: seasonDoc.auctionConfig || null,
        auditLogEntriesCount: Array.isArray(seasonDoc.auditLog) ? seasonDoc.auditLog.length : 0
    };

    return {
        ...eligibility,
        exactConfirmationRequired: getExpectedSeasonLabel(seasonDoc),
        initialStateAfterReset: {
            status: TOURNAMENT_STATUSES.OPEN,
            seasonPhase: SEASON_PHASES.NOT_STARTED,
            retentionLocked: seasonNumber === 1,
            baseRtmCardsPerTeam: Number(seasonDoc.retentionConfig?.baseRtmCards || 0),
            defaultPurse: Number(seasonDoc.auctionConfig?.defaultPurse ?? 120)
        },
        season: {
            _id: String(seasonDoc._id),
            seasonName: getExpectedSeasonLabel(seasonDoc),
            seasonNumber,
            status: seasonDoc.status,
            seasonPhase: seasonDoc.seasonPhase,
            isTestSeason: Boolean(seasonDoc.isTestSeason),
            isDefaultLegacy: false,
            usesLegacyCollections: false,
            resetGeneration: Number(seasonDoc.resetGeneration || 0),
            resetCount: Number(seasonDoc.resetCount || 0),
            lastResetAt: seasonDoc.lastResetAt || null,
            parentTournamentName: parentTournament?.name || null
        },
        affectedCounts,
        preservedSummary
    };
}

/**
 * Atomically resets an explicitly designated TEST season back to its initial playable setup phase
 * inside a MongoDB multi-document transaction while strictly preserving identity, config, team owners,
 * custom initial purses, player pool, and previous-season retention/RTM source eligibility.
 */
export async function executeSeasonReset(seasonId, adminUser, options = {}, deps = {}) {
    assertAdminActor(adminUser);

    const mongooseLib = deps.mongoose || mongoose;
    const TournamentModel = deps.Tournament || Tournament;
    const SeasonModel = deps.Season || Season;
    const SeasonTeamModel = deps.SeasonTeam || SeasonTeam;
    const SeasonPlayerModel = deps.SeasonPlayer || SeasonPlayer;
    const SeasonAuctionStateModel = deps.SeasonAuctionState || SeasonAuctionState;
    const SeasonTradeModel = deps.SeasonTrade || SeasonTrade;
    const SeasonUserInteractionModel = deps.SeasonUserInteraction || SeasonUserInteraction;
    const PlayerReplacementModel = deps.PlayerReplacement || PlayerReplacement;
    const timerUpdater = deps.updateAuctionTimer || updateAuctionTimer;
    const genUpdater = deps.setRoomResetGeneration || setRoomResetGeneration;
    const injectFaultAfterTeams = deps.__injectFaultAfterTeams || null;

    if (!seasonId || !mongoose.Types.ObjectId.isValid(String(seasonId))) {
        throw new SeasonResetError('Valid seasonId is required.', 400, 'INVALID_SEASON_ID');
    }

    if (options.explicitConfirm !== true) {
        throw new SeasonResetError('Explicit final confirmation is required to reset this season.', 400, 'EXPLICIT_CONFIRM_REQUIRED');
    }

    const existingSeason = await SeasonModel.findById(seasonId).lean();
    if (!existingSeason) {
        throw new SeasonResetError('Season not found.', 404, 'SEASON_NOT_FOUND');
    }

    const eligibility = await evaluateSeasonResetEligibility(existingSeason, { Season: SeasonModel });
    if (!eligibility.eligibleToReset) {
        const statusCode = eligibility.permanentlyBlocked ? 403 : existingSeason.resetInProgress ? 409 : 403;
        const code = eligibility.permanentlyBlocked
            ? 'PERMANENTLY_PROTECTED'
            : existingSeason.resetInProgress
            ? 'RESET_IN_PROGRESS'
            : eligibility.dependentSeasons.length > 0
            ? 'DEPENDENT_SEASONS_EXIST'
            : 'NOT_TEST_SEASON';
        throw new SeasonResetError(eligibility.blockers[0], statusCode, code, {
            blockers: eligibility.blockers
        });
    }

    const expectedName = getExpectedSeasonLabel(existingSeason);
    if (String(options.confirmSeasonName || '').trim() !== expectedName) {
        throw new SeasonResetError(
            `Exact season name confirmation failed. Expected "${expectedName}".`,
            400,
            'CONFIRMATION_MISMATCH'
        );
    }

    // Atomically claim the reset lock so concurrent resets and gameplay writes are blocked immediately
    const lockedSeason = await SeasonModel.findOneAndUpdate(
        {
            _id: existingSeason._id,
            isTestSeason: true,
            usesLegacyCollections: { $ne: true },
            isDefaultLegacy: { $ne: true },
            status: { $nin: [TOURNAMENT_STATUSES.CLOSED, TOURNAMENT_STATUSES.ARCHIVED] },
            seasonPhase: { $ne: SEASON_PHASES.SEASON_ENDED },
            resetInProgress: { $ne: true }
        },
        { $set: { resetInProgress: true } },
        { new: true }
    );

    if (!lockedSeason) {
        throw new SeasonResetError(
            'Season reset could not acquire lock (already resetting or no longer eligible).',
            409,
            'RESET_LOCK_CONFLICT'
        );
    }

    const sId = lockedSeason._id;
    const roomName = `season:${sId}`;
    let committed = false;
    let resetResult = null;
    const session = await mongooseLib.startSession();

    try {
        // Re-check dependent seasons under lock before mutating anything
        const postLockDeps = await findDependentLaterSeasons(lockedSeason, SeasonModel);
        if (postLockDeps.length > 0) {
            throw new SeasonResetError(
                'Later dependent seasons exist; reset aborted.',
                409,
                'DEPENDENT_SEASONS_EXIST'
            );
        }

        // Stop any active in-memory timer immediately before transaction writes begin
        timerUpdater(null, roomName, sId);

        const parentTournament = lockedSeason.tournamentId
            ? await TournamentModel.findById(lockedSeason.tournamentId).select('_id name config').lean()
            : null;
        const resolvedConfig = resolveAcquisitionConfig(
            { seasonDoc: lockedSeason, parentTournament },
            null
        );
        const resolvedTransitionDuration = resolveTransitionDurationSeconds(
            { seasonDoc: lockedSeason, parentTournament },
            null
        );
        const resolvedRtmDuration = resolveRtmDecisionDurationSeconds(
            { seasonDoc: lockedSeason, parentTournament },
            null
        );

        const seasonNumber = Number(lockedSeason.seasonNumber || 1);
        const initialBaseRtmCards = Number(lockedSeason.retentionConfig?.baseRtmCards || 0);
        const nextResetGeneration = Number(lockedSeason.resetGeneration || 0) + 1;
        const now = new Date();
        const auditReason =
            (options.reason && String(options.reason).trim()) ||
            `Admin reset of designated TEST season "${expectedName}"`;

        await session.withTransaction(async () => {
            // Snapshot counts strictly scoped to this seasonId inside transaction
            const [playerResetRes, teamResetRes, deletedTradesRes, deletedInteractionsRes, deletedReplacementsRes] = await Promise.all([
                SeasonPlayerModel.updateMany(
                    { seasonId: sId },
                    {
                        $set: {
                            status: 'AVAILABLE',
                            soldPrice: null,
                            soldToTeam: null,
                            isRetained: false,
                            retentionOrder: null,
                            retentionPrice: null,
                            rtmAppliedTxId: null,
                            points: {
                                total: 0,
                                batting: 0,
                                bowling: 0,
                                fielding: 0,
                                announcement: 0
                            },
                            perMatchPoints: [],
                            isInPlaying11: false,
                            isCaptain: false,
                            isViceCaptain: false,
                            hasBeenTraded: false,
                            tradedAt: null,
                            lastTradeId: null,
                            acquiredVia: null,
                            replacedAt: null,
                            replacedByPlayerId: null,
                            replacedForTeam: null,
                            replacementOperationId: null,
                            replacementEffectiveWeek: null,
                            reservedForReplacementId: null,
                            reservedForTeam: null
                        }
                    },
                    { session }
                ),
                // Pipeline update restores each team's own preserved totalPurse (including custom team overrides)
                SeasonTeamModel.updateMany(
                    { seasonId: sId },
                    [
                        {
                            $set: {
                                remainingPurse: '$totalPurse',
                                playersBought: [],
                                playing11: [],
                                captain: null,
                                viceCaptain: null,
                                squadSize: 0,
                                overseasCount: 0,
                                totalSpent: 0,
                                totalPoints: 0,
                                weeklyPoints: [],
                                playing11History: [],
                                retainedPlayers: [],
                                retentionSubmitted: false,
                                retentionSubmittedAt: null,
                                retentionSubmittedBy: null,
                                retentionSubmissionTxId: null,
                                retentionCost: 0,
                                baseRtmCards: initialBaseRtmCards,
                                unusedRetentionRtmBonus: 0,
                                adminBonusRtmCards: 0,
                                awardedBonusTxIds: [],
                                usedRtmCards: 0,
                                remainingRtmCards: initialBaseRtmCards,
                                rtmHistory: [],
                                lineupReviewRequired: false,
                                lineupReviewReason: null,
                                captainReassignmentRequired: false,
                                viceCaptainReassignmentRequired: false
                            }
                        }
                    ],
                    { session, updatePipeline: true }
                ),
                SeasonTradeModel.deleteMany({ seasonId: sId }, { session }),
                SeasonUserInteractionModel.deleteMany({ seasonId: sId }, { session }),
                PlayerReplacementModel.deleteMany({ seasonId: sId }, { session })
            ]);

            if (typeof injectFaultAfterTeams === 'function') {
                await injectFaultAfterTeams(session);
            }

            // Reset SeasonAuctionState singleton and bump resetGeneration
            const resetAuctionDoc = await SeasonAuctionStateModel.findOneAndUpdate(
                { seasonId: sId },
                {
                    $set: {
                        seasonId: sId,
                        tournamentId: lockedSeason.tournamentId,
                        season: seasonNumber,
                        status: 'WAITING',
                        currentPlayer: null,
                        currentBid: 0,
                        highestBidder: null,
                        bidHistory: [],
                        bidVersion: 0,
                        roundVersion: 0,
                        resetGeneration: nextResetGeneration,
                        timerEndsAt: null,
                        remainingTime: null,
                        bidDuration: resolvedConfig.bidDuration,
                        transitionDurationSeconds: resolvedTransitionDuration,
                        rtmDurationSeconds: resolvedRtmDuration,
                        lastSetTimingConfig: {
                            setNumber: null,
                            bidDurationSeconds: null,
                            transitionDurationSeconds: null,
                            rtmDurationSeconds: null
                        },
                        isTradingOpen: false,
                        automationMode: 'MANUAL',
                        pendingModeSwitch: null,
                        setState: buildEmptySetState(),
                        rtmState: buildEmptyRtmState(resolvedRtmDuration),
                        updatedAt: now
                    }
                },
                { upsert: true, new: true, session }
            );

            const affectedCounts = {
                playersReset: playerResetRes.modifiedCount ?? playerResetRes.matchedCount ?? 0,
                teamsReset: teamResetRes.modifiedCount ?? teamResetRes.matchedCount ?? 0,
                tradesDeleted: deletedTradesRes.deletedCount ?? 0,
                interactionsDeleted: deletedInteractionsRes.deletedCount ?? 0,
                replacementsDeleted: deletedReplacementsRes.deletedCount ?? 0
            };

            const updatedSeason = await SeasonModel.findByIdAndUpdate(
                sId,
                {
                    $set: {
                        status: TOURNAMENT_STATUSES.OPEN,
                        seasonPhase: SEASON_PHASES.NOT_STARTED,
                        isPlayingXILocked: false,
                        isCaptaincyLocked: false,
                        currentWeek: 1,
                        weekStartTime: null,
                        weekData: [],
                        retentionLocked: seasonNumber === 1,
                        retentionConversionAppliedAt: null,
                        rtmLockSummaries: [],
                        endedAt: null,
                        endedBy: null,
                        phaseUpdatedAt: now,
                        phaseUpdatedBy: adminUser.userId,
                        resetGeneration: nextResetGeneration,
                        resetInProgress: false,
                        lastResetAt: now,
                        lastResetBy: adminUser.userId
                    },
                    $inc: { resetCount: 1 },
                    $push: {
                        phaseHistory: {
                            fromPhase: lockedSeason.seasonPhase,
                            toPhase: SEASON_PHASES.NOT_STARTED,
                            fromStatus: lockedSeason.status,
                            toStatus: TOURNAMENT_STATUSES.OPEN,
                            adminId: adminUser.userId,
                            reason: `[RESET #${nextResetGeneration}] ${auditReason}`,
                            timestamp: now
                        },
                        auditLog: {
                            adminId: adminUser.userId,
                            operation: 'RESET_TEST_SEASON',
                            reason: auditReason,
                            affectedCollection: 'Season',
                            affectedIds: [String(sId)],
                            before: {
                                status: lockedSeason.status,
                                seasonPhase: lockedSeason.seasonPhase,
                                resetGeneration: Number(lockedSeason.resetGeneration || 0),
                                retentionLocked: Boolean(lockedSeason.retentionLocked),
                                currentWeek: Number(lockedSeason.currentWeek || 1),
                                finalizedWeeks: Array.isArray(lockedSeason.weekData)
                                    ? lockedSeason.weekData.filter((w) => w.isFinalized).length
                                    : 0
                            },
                            after: {
                                status: TOURNAMENT_STATUSES.OPEN,
                                seasonPhase: SEASON_PHASES.NOT_STARTED,
                                resetGeneration: nextResetGeneration,
                                retentionLocked: seasonNumber === 1,
                                currentWeek: 1,
                                affectedCounts
                            },
                            timestamp: now
                        }
                    }
                },
                { new: true, session }
            );

            resetResult = {
                season: updatedSeason,
                auctionState: resetAuctionDoc,
                resetGeneration: nextResetGeneration,
                affectedCounts,
                resetAt: now
            };
        });

        committed = true;
    } catch (err) {
        if (isTransactionUnsupportedError(err)) {
            throw new SeasonResetError(
                'MongoDB replica set or Atlas deployment with multi-document transactions is required for safe season reset.',
                503,
                'TRANSACTIONS_REQUIRED'
            );
        }
        throw err;
    } finally {
        await session.endSession();
        if (!committed) {
            // Release reset lock without mutating gameplay data or bumping resetGeneration
            await SeasonModel.updateOne({ _id: sId }, { $set: { resetInProgress: false } }).catch(() => {});
        }
    }

    // Invalidate all in-memory timers & callbacks older than the committed generation
    genUpdater(roomName, resetResult.resetGeneration);
    timerUpdater(null, roomName, sId, { resetGeneration: resetResult.resetGeneration });

    return resetResult;
}
