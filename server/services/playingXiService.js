import mongoose from 'mongoose';
import TournamentUser from '../models/TournamentUser.js';
import {
    getSeasonContext,
    hydrateSeasonPlayer,
    SEASON_PLAYER_POPULATE
} from '../utils/seasonContext.js';
import {
    assertTournamentWritable,
    TOURNAMENT_OPERATIONS
} from '../utils/tournamentPolicy.js';
import { resolveAuthoritativePlayerOverseas } from '../utils/acquisitionConfig.js';

export class PlayingXiError extends Error {
    constructor(message, statusCode = 400) {
        super(message);
        this.name = 'PlayingXiError';
        this.statusCode = statusCode;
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

export function validateBattingPositionRules(player, position) {
    if (!player?.battingPositionGroup) return { valid: true };

    const group = player.battingPositionGroup;
    let validGroups = [];
    let reqName = '';

    if (position >= 1 && position <= 2) {
        validGroups = [1];
        reqName = 'Opener';
    } else if (position >= 3 && position <= 8) {
        validGroups = [2, 3, 4];
        reqName = 'Middle Order, Lower Middle, or Tail';
    } else if (position >= 9 && position <= 11) {
        validGroups = [4];
        reqName = 'Tail';
    }

    if (validGroups.length > 0 && !validGroups.includes(group)) {
        const groupName =
            group === 1
                ? 'Opener'
                : group === 2
                ? 'Middle Order'
                : group === 3
                ? 'Lower Middle'
                : 'Tail';
        return {
            valid: false,
            message: `Player ${player.name} (${groupName}) cannot bat at position ${position} (${reqName} required)`
        };
    }
    return { valid: true };
}

export async function findUserSeasonTeamCode(seasonId, userId, deps = {}) {
    const TournamentUserModel = deps.TournamentUser || TournamentUser;
    let membership = await TournamentUserModel.findOne({ seasonId, user: userId });
    if (!membership) {
        membership = await TournamentUserModel.findOne({
            tournament: seasonId,
            user: userId,
            $or: [{ seasonId: { $exists: false } }, { seasonId: null }]
        });
    }
    return membership?.teamCode ? String(membership.teamCode).trim().toUpperCase() : null;
}

/**
 * Validates and atomically persists Playing XI, captain, vice-captain, and scoped
 * player flags inside a MongoDB replica-set transaction.
 * Preserves existing XI limits (11 players, max 4 overseas, >=1 WK, >=5 Bowler/All-Rounder),
 * historical weekly selections, purchase prices, purse balances, and scoring data.
 */
export async function savePlayingXiSelection({
    seasonId,
    userId,
    userRole,
    teamCodeOverride = null,
    body,
    deps = {}
}) {
    const mongooseLib = deps.mongoose || mongoose;
    const ctx = await getSeasonContext(seasonId, deps);
    const seasonDoc = ctx.seasonDoc || ctx.tournament;

    assertTournamentWritable(seasonDoc, TOURNAMENT_OPERATIONS.PLAYING_XI, {
        userRole,
        adminId: userId,
        adminOverride: body?.adminOverride,
        reason: body?.reason
    });

    if (seasonDoc.isPlayingXILocked) {
        throw new PlayingXiError('Playing XI submissions are locked by the Admin.', 403);
    }

    const teamCode = teamCodeOverride
        ? String(teamCodeOverride).trim().toUpperCase()
        : await findUserSeasonTeamCode(ctx.seasonId, userId, deps);
    if (!teamCode) {
        throw new PlayingXiError('You do not have a team in this season.', 403);
    }

    let itemsToProcess = [];
    let selectedCaptain = null;
    let selectedViceCaptain = null;

    if (body?.players && Array.isArray(body.players)) {
        itemsToProcess = body.players;
        selectedCaptain = body.captainId ?? null;
        selectedViceCaptain = body.viceCaptainId ?? null;
    } else if (Array.isArray(body)) {
        itemsToProcess = body;
    } else if (Array.isArray(body?.playerIds)) {
        itemsToProcess = body.playerIds.map((pid, index) => ({
            playerId: pid,
            battingPosition: index + 1
        }));
        selectedCaptain = body.captainId ?? null;
        selectedViceCaptain = body.viceCaptainId ?? null;
    } else {
        throw new PlayingXiError('Invalid payload format.', 400);
    }

    if (itemsToProcess.length !== 11) {
        throw new PlayingXiError('You must select exactly 11 players.', 400);
    }

    const inputIds = itemsToProcess.map((p) => String(p.playerId || ''));
    const uniqueParams = new Set(inputIds.filter(Boolean));
    if (uniqueParams.size !== 11) {
        throw new PlayingXiError('Duplicate players in selection.', 400);
    }

    const { Team: TeamModel, Player: PlayerModel } = ctx.models;
    const session = await mongooseLib.startSession();
    let resultPayload = null;

    try {
        await session.withTransaction(async () => {
            const team = await TeamModel.findOne({
                ...ctx.scopeFilter,
                code: teamCode
            }).session(session);
            if (!team) {
                throw new PlayingXiError('Team not found.', 404);
            }

            let rawQuery = PlayerModel.find({
                ...ctx.scopeFilter,
                _id: { $in: inputIds }
            }).session(session);
            if (!ctx.isSeasonOne && typeof rawQuery.populate === 'function') {
                rawQuery = rawQuery.populate(
                    SEASON_PLAYER_POPULATE.map((p) => ({
                        ...p,
                        options: { ...(p.options || {}), session: null }
                    }))
                );
            }
            const rawPlayers = await rawQuery;
            if (!Array.isArray(rawPlayers) || rawPlayers.length !== 11) {
                throw new PlayingXiError('One or more invalid player IDs.', 400);
            }

            const rawMap = new Map(rawPlayers.map((doc) => [String(doc._id), doc]));
            const hydratedMap = new Map(
                rawPlayers.map((doc) => [
                    String(doc._id),
                    ctx.isSeasonOne ? doc : hydrateSeasonPlayer(doc)
                ])
            );

            let overseasCount = 0;
            let wkCount = 0;
            let bowlerCount = 0;

            for (const rawDoc of rawPlayers) {
                const hydrated = hydratedMap.get(String(rawDoc._id));
                const isOverseas = resolveAuthoritativePlayerOverseas(ctx, rawDoc, hydrated);
                if (isOverseas) overseasCount += 1;
                if (hydrated.role === 'Wicket Keeper') wkCount += 1;
                if (hydrated.role === 'Bowler' || hydrated.role === 'All-Rounder') bowlerCount += 1;
            }

            // Preserve approved Playing XI limits (distinct from full-squad limits)
            if (overseasCount > 4 || wkCount < 1 || bowlerCount < 5) {
                throw new PlayingXiError('Playing XI does not meet squad formation rules', 400);
            }

            const ownedPlayerIds = new Set((team.playersBought || []).map((id) => String(id)));

            for (const item of itemsToProcess) {
                const pid = String(item.playerId);
                const rawDoc = rawMap.get(pid);
                const player = hydratedMap.get(pid);

                if (!ownedPlayerIds.has(pid)) {
                    throw new PlayingXiError(`Security violation: You do not own player ${player?.name || pid}`, 403);
                }
                if (rawDoc?.soldToTeam && String(rawDoc.soldToTeam).trim().toUpperCase() !== String(team.code).trim().toUpperCase()) {
                    throw new PlayingXiError(`Ownership conflict: Player ${player?.name || pid} no longer belongs to ${team.code}.`, 409);
                }
                if (rawDoc?.status === 'REPLACED') {
                    throw new PlayingXiError(`Player ${player?.name || pid} has been replaced and is no longer eligible for the Playing XI.`, 400);
                }
                if (rawDoc?.reservedForReplacementId) {
                    throw new PlayingXiError(`Player ${player?.name || pid} is reserved for a pending replacement.`, 409);
                }
                if (rawDoc?.status && !['SOLD', 'RETAINED'].includes(rawDoc.status)) {
                    throw new PlayingXiError(`Player ${player?.name || pid} is not an active squad member (status: ${rawDoc.status}).`, 400);
                }

                const posCheck = validateBattingPositionRules(player, item.battingPosition);
                if (!posCheck.valid) {
                    throw new PlayingXiError(posCheck.message, 400);
                }
            }

            if (seasonDoc?.isCaptaincyLocked) {
                selectedCaptain = team.captain ?? null;
                selectedViceCaptain = team.viceCaptain ?? null;
            }

            if (selectedCaptain && !uniqueParams.has(String(selectedCaptain))) {
                throw new PlayingXiError('Captain must be part of the Playing XI.', 400);
            }
            if (selectedViceCaptain && !uniqueParams.has(String(selectedViceCaptain))) {
                throw new PlayingXiError('Vice-Captain must be part of the Playing XI.', 400);
            }
            if (selectedCaptain && selectedViceCaptain && String(selectedCaptain) === String(selectedViceCaptain)) {
                throw new PlayingXiError('Captain and Vice-Captain cannot be the same player.', 400);
            }

            team.playing11 = inputIds;
            team.captain = selectedCaptain || null;
            team.viceCaptain = selectedViceCaptain || null;
            team.lineupReviewRequired = false;
            team.lineupReviewReason = null;
            if (team.captain) {
                team.captainReassignmentRequired = false;
            }
            if (team.viceCaptain) {
                team.viceCaptainReassignmentRequired = false;
            }
            await team.save({ session });

            await PlayerModel.updateMany(
                { ...ctx.scopeFilter, _id: { $in: team.playersBought || [] } },
                { $set: { isInPlaying11: false, isCaptain: false, isViceCaptain: false } },
                { session }
            );

            await PlayerModel.updateMany(
                { ...ctx.scopeFilter, _id: { $in: inputIds } },
                { $set: { isInPlaying11: true } },
                { session }
            );

            if (team.captain) {
                await PlayerModel.findOneAndUpdate(
                    { ...ctx.scopeFilter, _id: team.captain },
                    { $set: { isCaptain: true } },
                    { session }
                );
            }

            if (team.viceCaptain) {
                await PlayerModel.findOneAndUpdate(
                    { ...ctx.scopeFilter, _id: team.viceCaptain },
                    { $set: { isViceCaptain: true } },
                    { session }
                );
            }

            if (typeof deps.onAfterAtomicUpdates === 'function') {
                await deps.onAfterAtomicUpdates(session);
            }

            resultPayload = {
                success: true,
                message: 'Playing XI saved successfully',
                playing11: team.playing11,
                captain: team.captain,
                viceCaptain: team.viceCaptain
            };
        });
    } catch (err) {
        if (isTransactionUnsupportedError(err)) {
            throw new PlayingXiError(
                'MongoDB replica set transactions are required for atomic Playing XI updates.',
                503
            );
        }
        throw err;
    } finally {
        await session.endSession();
    }

    return resultPayload;
}
