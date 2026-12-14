/**
 * Pure state-merging helpers for real-time auction synchronization.
 * Guards against out-of-order bid updates, timer resets, re-nominations, and stale full-state snapshots.
 */

export function applyAuctionStatePatch(prev, nextState) {
    if (!nextState || typeof nextState !== 'object') return prev;
    if (!prev || typeof prev !== 'object') return nextState;

    const prevPlayerId = prev.currentPlayer?._id ? String(prev.currentPlayer._id) : null;
    const nextPlayerId = nextState.currentPlayer?._id ? String(nextState.currentPlayer._id) : null;
    const prevRound = Number(prev.roundVersion || 0);
    const nextRound = Number(nextState.roundVersion || 0);
    const prevVersion = Number(prev.bidVersion || 0);
    const nextVersion = Number(nextState.bidVersion || 0);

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

    return {
        ...prev,
        ...nextState
    };
}

export function applyIncrementalBidUpdate(prev, bidUpdate) {
    if (!bidUpdate || typeof bidUpdate !== 'object') {
        return { nextState: prev, applied: false, needsFullSync: false };
    }
    if (!prev || typeof prev !== 'object') {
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
        nextHistory = isDuplicateTop ? prevHistory : [nextEntry, ...prevHistory];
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
