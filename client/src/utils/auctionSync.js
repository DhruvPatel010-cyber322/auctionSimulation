/**
 * Pure state-merging helpers for real-time auction synchronization.
 * Guards against out-of-order bid updates, timer resets, re-nominations, stale RTM events,
 * and stale full-state snapshots.
 */
import { recordServerTimeHint } from './clockSync.js';

function getDeadlineMs(val) {
    if (!val) return 0;
    const ms = val instanceof Date ? val.getTime() : new Date(val).getTime();
    return Number.isFinite(ms) ? ms : 0;
}

function extractPlayerId(val) {
    if (!val) return null;
    if (typeof val === 'string') return val;
    if (typeof val === 'object') return val._id ? String(val._id) : val.id ? String(val.id) : null;
    return null;
}

function isHydratedPlayer(val) {
    return Boolean(val && typeof val === 'object' && typeof val.name === 'string' && val.name.trim().length > 0);
}

function resolveMergedCurrentPlayer(prevPlayer, nextPlayer) {
    if (nextPlayer === undefined) return prevPlayer;
    if (nextPlayer === null) return null;
    if (isHydratedPlayer(nextPlayer)) return nextPlayer;

    // Incoming currentPlayer is unpopulated/partial (e.g. bare ObjectId or { _id }):
    // preserve hydrated prevPlayer ONLY when IDs match strictly — never leak a previous nomination's info.
    const prevId = extractPlayerId(prevPlayer);
    const nextId = extractPlayerId(nextPlayer);
    if (prevId && nextId && prevId === nextId && isHydratedPlayer(prevPlayer)) {
        return prevPlayer;
    }
    return nextPlayer;
}

/**
 * Safely merges RTM stage state across opportunity, transitions, reconnects, and partial socket payloads.
 * Preserves hydrated player identity/photo/role strictly for the matching txId/playerId and never leaks
 * a prior nomination's player details.
 */
export function mergeRtmState(prevRtm, incomingRtm, fallbackPlayer = null, completedTxIds = null) {
    if (!incomingRtm || typeof incomingRtm !== 'object') return null;
    const phase = incomingRtm.phase || 'NONE';
    if (!incomingRtm.active || phase === 'NONE' || phase === 'COMPLETED') {
        return null;
    }
    if (incomingRtm.txId && completedTxIds && completedTxIds.has(incomingRtm.txId)) {
        return null;
    }

    const sameTx = Boolean(prevRtm?.txId && incomingRtm?.txId && prevRtm.txId === incomingRtm.txId);
    if (sameTx && Number(incomingRtm.roundVersion || 0) < Number(prevRtm.roundVersion || 0)) {
        return prevRtm;
    }

    const incomingPlayerId = extractPlayerId(incomingRtm.player) || extractPlayerId(incomingRtm.playerId);
    const prevPlayerId = extractPlayerId(prevRtm?.player) || extractPlayerId(prevRtm?.playerId);
    const fallbackPlayerId = extractPlayerId(fallbackPlayer);

    let resolvedPlayer = null;
    if (isHydratedPlayer(incomingRtm.player)) {
        resolvedPlayer = incomingRtm.player;
    } else if (isHydratedPlayer(incomingRtm.playerId)) {
        resolvedPlayer = incomingRtm.playerId;
    } else if (
        (sameTx || (incomingPlayerId && prevPlayerId && incomingPlayerId === prevPlayerId)) &&
        isHydratedPlayer(prevRtm?.player)
    ) {
        resolvedPlayer = prevRtm.player;
    } else if (
        incomingPlayerId &&
        fallbackPlayerId &&
        incomingPlayerId === fallbackPlayerId &&
        isHydratedPlayer(fallbackPlayer)
    ) {
        resolvedPlayer = fallbackPlayer;
    }

    return {
        ...(sameTx ? prevRtm : {}),
        ...incomingRtm,
        ...(resolvedPlayer ? { player: resolvedPlayer } : {})
    };
}

export function applyAuctionStatePatch(prev, nextState) {
    if (!nextState || typeof nextState !== 'object') return prev;
    if (nextState.serverTime != null) {
        recordServerTimeHint(nextState.serverTime);
    }
    if (!prev || typeof prev !== 'object') return nextState;

    const prevPlayerId = extractPlayerId(prev.currentPlayer);
    const nextPlayerId = extractPlayerId(nextState.currentPlayer);
    const mergedCurrentPlayer = resolveMergedCurrentPlayer(prev.currentPlayer, nextState.currentPlayer);
    const prevResetGen = Number(prev.resetGeneration || 0);
    const nextResetGen = nextState.resetGeneration != null ? Number(nextState.resetGeneration) : prevResetGen;
    const prevRound = Number(prev.roundVersion || 0);
    const nextRound = Number(nextState.roundVersion || 0);
    const prevVersion = Number(prev.bidVersion || 0);
    const nextVersion = Number(nextState.bidVersion || 0);

    // Reject stale full-state snapshots from before a committed season reset
    if (nextResetGen < prevResetGen) {
        return prev;
    }

    // Always accept authoritative state from a newer reset generation even though roundVersion resets to 0
    if (nextResetGen > prevResetGen) {
        return {
            ...nextState,
            resetGeneration: nextResetGen,
            timerEndsAt: nextState.status === 'ACTIVE' || nextState.status === 'PAUSED' ? (nextState.timerEndsAt ?? null) : null
        };
    }

    // Reject stale full-state snapshots from an earlier auction round or timer reset
    if (nextRound < prevRound) {
        return prev;
    }

    // Within the same round & active player, protect newer local bid state from a delayed full snapshot
    if (
        nextRound === prevRound &&
        prev.status === 'ACTIVE' &&
        nextState.status === 'ACTIVE' &&
        prevPlayerId &&
        nextPlayerId === prevPlayerId &&
        nextVersion < prevVersion
    ) {
        return {
            ...prev,
            ...nextState,
            currentPlayer: mergedCurrentPlayer,
            currentBid: prev.currentBid,
            highestBidder: prev.highestBidder,
            bidHistory: prev.bidHistory,
            bidVersion: prev.bidVersion,
            roundVersion: prev.roundVersion,
            timerEndsAt: prev.timerEndsAt,
            timer: prev.timer,
            remainingTime: prev.remainingTime
        };
    }

    // Also guard same-round same-version active timer from being pushed backwards by a delayed snapshot
    const isFinalized = nextState.status === 'SOLD' || nextState.status === 'UNSOLD' || nextState.status === 'WAITING';
    const nextTimerEndsAt = isFinalized
        ? null
        : nextState.timerEndsAt !== undefined
        ? nextState.timerEndsAt
        : prev.timerEndsAt;

    if (
        !isFinalized &&
        nextRound === prevRound &&
        prev.status === 'ACTIVE' &&
        nextState.status === 'ACTIVE' &&
        prevPlayerId === nextPlayerId &&
        nextVersion === prevVersion &&
        prev.timerEndsAt &&
        nextState.timerEndsAt &&
        getDeadlineMs(nextState.timerEndsAt) < getDeadlineMs(prev.timerEndsAt)
    ) {
        return {
            ...prev,
            ...nextState,
            currentPlayer: mergedCurrentPlayer,
            timerEndsAt: prev.timerEndsAt
        };
    }

    return {
        ...prev,
        ...nextState,
        currentPlayer: mergedCurrentPlayer,
        timerEndsAt: nextTimerEndsAt
    };
}

export function applyIncrementalBidUpdate(prev, bidUpdate) {
    if (!bidUpdate || typeof bidUpdate !== 'object') {
        return { nextState: prev, applied: false, needsFullSync: false };
    }
    if (bidUpdate.serverTime != null) {
        recordServerTimeHint(bidUpdate.serverTime);
    }
    if (!prev || typeof prev !== 'object') {
        return { nextState: prev, applied: false, needsFullSync: true };
    }

    const prevResetGen = Number(prev.resetGeneration || 0);
    const nextResetGen = bidUpdate.resetGeneration != null ? Number(bidUpdate.resetGeneration) : prevResetGen;
    if (nextResetGen < prevResetGen) {
        return { nextState: prev, applied: false, needsFullSync: false };
    }
    if (nextResetGen > prevResetGen) {
        return { nextState: prev, applied: false, needsFullSync: true };
    }

    const currentPlayerId = prev.currentPlayer?._id ? String(prev.currentPlayer._id) : null;
    const incomingPlayerId = bidUpdate.playerId ? String(bidUpdate.playerId) : null;

    if (incomingPlayerId && currentPlayerId !== incomingPlayerId) {
        return { nextState: prev, applied: false, needsFullSync: true };
    }

    const currentRound = prev.roundVersion != null ? Number(prev.roundVersion) : null;
    const incomingRound = bidUpdate.roundVersion != null ? Number(bidUpdate.roundVersion) : null;
    if (currentRound !== null && incomingRound !== null) {
        if (incomingRound < currentRound) {
            return { nextState: prev, applied: false, needsFullSync: false };
        }
        if (incomingRound > currentRound) {
            return { nextState: prev, applied: false, needsFullSync: true };
        }
    }

    // Do not resurrect an active bid on a round that already finalized locally (SOLD/UNSOLD)
    if ((prev.status === 'SOLD' || prev.status === 'UNSOLD') && bidUpdate.status === 'ACTIVE') {
        if (incomingRound === null || currentRound === null || incomingRound <= currentRound) {
            return { nextState: prev, applied: false, needsFullSync: false };
        }
    }

    const currentVersion = Number(prev.bidVersion || 0);
    const incomingVersion = Number(bidUpdate.bidVersion || 0);

    if (incomingVersion > 0 && incomingVersion <= currentVersion) {
        return { nextState: prev, applied: false, needsFullSync: false };
    }

    const prevHistory = Array.isArray(prev.bidHistory) ? prev.bidHistory : [];
    const nextEntry = bidUpdate.bidEntry;
    let nextHistory = prevHistory;

    if (nextEntry) {
        const isDuplicateTop =
            prevHistory.length > 0 &&
            prevHistory[0]?.team === nextEntry.team &&
            Number(prevHistory[0]?.amount) === Number(nextEntry.amount);
        nextHistory = isDuplicateTop ? prevHistory : [nextEntry, ...prevHistory.slice(0, 99)];
    }

    return {
        applied: true,
        needsFullSync: false,
        nextState: {
            ...prev,
            status: bidUpdate.status || prev.status,
            currentBid: bidUpdate.currentBid ?? prev.currentBid,
            highestBidder: bidUpdate.highestBidder !== undefined ? bidUpdate.highestBidder : prev.highestBidder,
            bidHistory: nextHistory,
            bidVersion: incomingVersion > 0 ? incomingVersion : currentVersion + 1,
            roundVersion: incomingRound !== null ? incomingRound : prev.roundVersion,
            bidDuration: bidUpdate.bidDuration ?? prev.bidDuration,
            timer: bidUpdate.timer ?? prev.timer,
            remainingTime: bidUpdate.remainingTime !== undefined ? bidUpdate.remainingTime : null,
            timerEndsAt: bidUpdate.timerEndsAt || prev.timerEndsAt
        }
    };
}
