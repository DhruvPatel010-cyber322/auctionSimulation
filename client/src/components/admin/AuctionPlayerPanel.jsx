import React, { useEffect, useState } from 'react';
import { Clock, Gavel, Globe, User, CheckCircle2, Layers } from 'lucide-react';
import StatusBadge from './StatusBadge';
import PreviousFantasyTeamCard from '../PreviousFantasyTeamCard';
import { toCr } from '../../utils/formatCurrency';
import { computeRemainingSeconds } from '../../utils/clockSync';
import { cn } from '../../lib/utils';

function computeTransitionSecondsLeft(setState = {}, fallbackTransitionTimer = 0) {
    if (setState.status === 'PAUSED_TRANSITION' && setState.remainingTransitionTime != null) {
        return Math.max(0, Math.ceil(Number(setState.remainingTransitionTime) / 1000));
    }
    if (setState.status === 'TRANSITION' && setState.transitionEndsAt) {
        return computeRemainingSeconds(setState.transitionEndsAt);
    }
    return fallbackTransitionTimer;
}

const AdminTransitionStatusBadge = React.memo(({ setState, fallbackTransitionTimer = 0 }) => {
    const isPausedTransition = setState?.status === 'PAUSED_TRANSITION';
    const [seconds, setSeconds] = useState(() =>
        computeTransitionSecondsLeft(setState, fallbackTransitionTimer)
    );

    useEffect(() => {
        if (setState?.status !== 'TRANSITION' || !setState?.transitionEndsAt) {
            const syncVal = computeTransitionSecondsLeft(setState, fallbackTransitionTimer);
            const id = setTimeout(() => setSeconds(syncVal), 0);
            return () => clearTimeout(id);
        }
        const update = () => setSeconds(computeTransitionSecondsLeft(setState, fallbackTransitionTimer));
        const initId = setTimeout(update, 0);
        const interval = setInterval(update, 200);
        return () => {
            clearTimeout(initId);
            clearInterval(interval);
        };
    }, [setState, fallbackTransitionTimer]);

    return (
        <StatusBadge
            label={isPausedTransition ? `Paused (${seconds}s left)` : `Next in ${seconds}s`}
            variant={isPausedTransition ? 'gold' : 'green'}
            pulse={!isPausedTransition}
        />
    );
});

const AdminTimerBadge = React.memo(({ auctionState, fallbackTimer = 0, fallbackTransitionTimer = 0 }) => {
    const status = auctionState?.status || 'WAITING';
    const setState = auctionState?.setState;
    const isTransition = setState?.status === 'TRANSITION' || setState?.status === 'PAUSED_TRANSITION';
    const isPausedTransition = setState?.status === 'PAUSED_TRANSITION';
    const isActive = status === 'ACTIVE';
    const isPaused = status === 'PAUSED' || isPausedTransition;

    const [bidSeconds, setBidSeconds] = useState(() => {
        if (auctionState?.timerEndsAt && status === 'ACTIVE') {
            return computeRemainingSeconds(auctionState.timerEndsAt);
        }
        if (status === 'PAUSED' && auctionState?.remainingTime != null) {
            return Math.max(0, Math.ceil(Number(auctionState.remainingTime) / 1000));
        }
        return fallbackTimer;
    });
    const [transitionSeconds, setTransitionSeconds] = useState(() =>
        computeTransitionSecondsLeft(setState, fallbackTransitionTimer)
    );

    useEffect(() => {
        if (!auctionState?.timerEndsAt || status !== 'ACTIVE') {
            const nextVal = status === 'PAUSED' && auctionState?.remainingTime != null
                ? Math.max(0, Math.ceil(Number(auctionState.remainingTime) / 1000))
                : fallbackTimer;
            const id = setTimeout(() => setBidSeconds(nextVal), 0);
            return () => clearTimeout(id);
        }
        const update = () => setBidSeconds(computeRemainingSeconds(auctionState.timerEndsAt));
        const initId = setTimeout(update, 0);
        const interval = setInterval(update, 150);
        return () => {
            clearTimeout(initId);
            clearInterval(interval);
        };
    }, [auctionState?.timerEndsAt, status, auctionState?.remainingTime, fallbackTimer]);

    useEffect(() => {
        if (setState?.status !== 'TRANSITION' || !setState?.transitionEndsAt) {
            const nextVal = computeTransitionSecondsLeft(setState, fallbackTransitionTimer);
            const id = setTimeout(() => setTransitionSeconds(nextVal), 0);
            return () => clearTimeout(id);
        }
        const update = () => setTransitionSeconds(computeTransitionSecondsLeft(setState, fallbackTransitionTimer));
        const initId = setTimeout(update, 0);
        const interval = setInterval(update, 200);
        return () => {
            clearTimeout(initId);
            clearInterval(interval);
        };
    }, [setState, fallbackTransitionTimer]);

    const activeTimerVal = isTransition ? transitionSeconds : bidSeconds;
    const isLowTimer = isActive && activeTimerVal > 0 && activeTimerVal <= 5;

    return (
        <div
            className={cn(
                'flex items-center gap-2 px-3.5 py-2 rounded-lg border tabular-nums',
                isLowTimer
                    ? 'bg-red-50 border-red-200 text-[#DC2626]'
                    : isTransition
                    ? 'bg-emerald-50 border-emerald-200 text-[#059669]'
                    : isPaused
                    ? 'bg-amber-50 border-amber-200 text-[#D97706]'
                    : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#111827]'
            )}
        >
            <Clock size={15} />
            <div className="text-right leading-none">
                <p className="text-[10px] uppercase tracking-wider text-[#64748B] font-medium">
                    {isTransition ? 'Next Player' : 'Countdown'}
                </p>
                <p className="text-lg font-semibold mt-0.5">{activeTimerVal}s</p>
            </div>
        </div>
    );
});

const AuctionPlayerPanel = ({
    auctionState,
    currentPlayer,
    currentBid = 0,
    highestBidder = null,
    timer = 0,
    transitionTimer = 0
}) => {
    const status = auctionState?.status || 'WAITING';
    const setState = auctionState?.setState || {};
    const isTransition = setState.status === 'TRANSITION' || setState.status === 'PAUSED_TRANSITION';
    const isPausedTransition = setState.status === 'PAUSED_TRANSITION';
    const isSetCompleted = setState.status === 'SET_COMPLETED';
    const isActive = status === 'ACTIVE';
    const isPaused = status === 'PAUSED' || isPausedTransition;

    const statusVariant =
        status === 'ACTIVE'
            ? 'green'
            : isPaused
            ? 'gold'
            : status === 'SOLD'
            ? 'blue'
            : status === 'UNSOLD'
            ? 'danger'
            : 'neutral';

    const totalSet = Number(setState.totalPlayersInSet || 0);
    const processedSet = Number(setState.processedPlayersCount || 0);
    const pct = totalSet > 0 ? Math.min(100, Math.round((processedSet / totalSet) * 100)) : 0;

    return (
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-3.5 sm:p-5 space-y-3">
            {/* Stage Status & Prominent Timer */}
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#E2E8F0]">
                <div className="flex items-center gap-2.5 flex-wrap">
                    <StatusBadge label={status} variant={statusVariant} pulse={isActive} />
                    <StatusBadge
                        label={auctionState?.automationMode === 'AUTO_SET' ? 'AUTO SET' : 'MANUAL'}
                        variant={auctionState?.automationMode === 'AUTO_SET' ? 'green' : 'blue'}
                    />
                    {setState.currentSetNumber != null && (
                        <StatusBadge
                            label={`Set ${setState.currentSetNumber}: ${setState.currentSetName || ''}`}
                            variant="neutral"
                        />
                    )}
                    {auctionState?.rtmState?.active && (
                        <StatusBadge label="RTM Pending" variant="gold" pulse />
                    )}
                </div>

                {auctionState?.rtmState?.active ? (
                    <StatusBadge label="RTM Timer Active" variant="gold" pulse />
                ) : (
                    <AdminTimerBadge
                        auctionState={auctionState}
                        fallbackTimer={timer}
                        fallbackTransitionTimer={transitionTimer}
                    />
                )}
            </div>

            {/* Compact Set Progress Bar */}
            {setState.currentSetNumber != null && totalSet > 0 && (
                <div className="p-3.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-[#111827] inline-flex items-center gap-1.5">
                            <Layers size={13} className="text-[#059669]" />
                            Set {setState.currentSetNumber} — {setState.currentSetName}
                        </span>
                        <span className="text-[#64748B] tabular-nums">
                            {processedSet}/{totalSet} processed · {setState.soldCount || 0} sold · {setState.unsoldCount || 0} unsold · {setState.remainingPlayersCount || 0} left
                        </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#475569]">
                        <span className="px-2 py-0.5 rounded bg-white border border-[#E2E8F0] tabular-nums">
                            Bid Timer: {setState.bidDurationSeconds ?? auctionState?.bidDuration ?? 15}s
                        </span>
                        <span className="px-2 py-0.5 rounded bg-white border border-[#E2E8F0] tabular-nums">
                            Next Player Delay: {setState.transitionDurationSeconds ?? auctionState?.transitionDurationSeconds ?? 3}s
                        </span>
                        <span className="px-2 py-0.5 rounded bg-white border border-[#E2E8F0] tabular-nums">
                            RTM Timer: {setState.rtmDurationSeconds ?? auctionState?.rtmDurationSeconds ?? 30}s
                        </span>
                    </div>
                    <div className="h-1.5 rounded-full bg-slate-200 overflow-hidden">
                        <div
                            className="h-full bg-[#059669] transition-all duration-300"
                            style={{ width: `${pct}%` }}
                        />
                    </div>
                </div>
            )}

            {/* Result Transition Banner */}
            {isTransition && setState.lastResult?.playerName && (
                <div className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <p className="text-[11px] font-semibold text-emerald-700 uppercase tracking-wider">
                            Result Recorded · Nominating Next Player
                        </p>
                        <p className="text-sm font-semibold text-[#111827] mt-0.5">
                            {setState.lastResult.playerName} —{' '}
                            {setState.lastResult.outcome === 'SOLD'
                                ? `SOLD to ${setState.lastResult.winningTeamName || setState.lastResult.winningTeamCode} for ₹${toCr(setState.lastResult.finalPrice)} Cr${setState.lastResult.viaRtm ? ' (RTM)' : ''}`
                                : 'UNSOLD'}
                        </p>
                    </div>
                    <AdminTransitionStatusBadge
                        setState={setState}
                        fallbackTransitionTimer={transitionTimer}
                    />
                </div>
            )}

            {/* Completed Set Summary Banner */}
            {isSetCompleted && (
                <div className="p-4 rounded-lg bg-blue-50 border border-blue-200 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[#111827] inline-flex items-center gap-1.5">
                            <CheckCircle2 size={14} className="text-[#059669]" />
                            Set {setState.currentSetNumber} ({setState.currentSetName}) Completed
                        </span>
                        <StatusBadge label="Start Next Set" variant="gold" />
                    </div>
                    <p className="text-xs text-[#64748B] tabular-nums">
                        Processed {setState.processedPlayersCount || 0} · Sold: {setState.soldCount || 0} · Unsold: {setState.unsoldCount || 0}
                    </p>
                    {Array.isArray(setState.completedResults) && setState.completedResults.length > 0 && (
                        <div className="max-h-28 overflow-y-auto space-y-1 pt-1">
                            {setState.completedResults.map((r, idx) => (
                                <div key={`${r.playerId}-${idx}`} className="flex items-center justify-between text-xs px-2.5 py-1.5 rounded bg-white border border-[#E2E8F0]">
                                    <span className="text-[#111827] font-medium">{r.playerName}</span>
                                    <span className={r.outcome === 'SOLD' ? 'text-[#059669] font-semibold tabular-nums' : 'text-[#DC2626] font-semibold'}>
                                        {r.outcome === 'SOLD' ? `${r.winningTeamCode} · ₹${toCr(r.finalPrice)} Cr` : 'UNSOLD'}
                                    </span>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}

            {/* Current Player Showcase */}
            {currentPlayer ? (
                <div className="flex flex-col sm:flex-row gap-3.5 sm:gap-5 items-center sm:items-start">
                    <div className="flex justify-center shrink-0">
                        {currentPlayer.image ? (
                            <img
                                src={currentPlayer.image}
                                alt={currentPlayer.name}
                                className="w-24 h-24 sm:w-28 sm:h-28 rounded-xl object-cover bg-[#F8FAFC] border border-[#E2E8F0]"
                            />
                        ) : (
                            <div className="w-24 h-24 sm:w-28 sm:h-28 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] flex items-center justify-center text-[#94A3B8]">
                                <User size={34} />
                            </div>
                        )}
                    </div>

                    <div className="flex-1 min-w-0 w-full space-y-2.5 text-center sm:text-left">
                        <div>
                            <h3 className="text-lg sm:text-xl font-semibold text-[#111827] tracking-tight truncate">
                                {currentPlayer.name}
                            </h3>
                            <div className="mt-1 flex flex-wrap items-center justify-center sm:justify-start gap-1.5 text-xs text-[#64748B]">
                                <StatusBadge label={currentPlayer.role || 'Player'} variant="blue" />
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#F8FAFC] border border-[#E2E8F0] text-[11px] text-[#111827]">
                                    <Globe size={11} className="text-[#64748B]" />
                                    {currentPlayer.country || 'Unknown'}
                                </span>
                                {(currentPlayer.isOverseas || (currentPlayer.country && currentPlayer.country !== 'India' && currentPlayer.country !== 'IND')) && (
                                    <StatusBadge label="Overseas" variant="gold" />
                                )}
                            </div>
                        </div>

                        <div className="grid grid-cols-3 gap-2">
                            <div className="p-2 sm:p-2.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
                                <p className="text-[10px] font-medium text-[#64748B]">Base</p>
                                <p className="text-xs sm:text-sm font-semibold text-[#111827] tabular-nums mt-0.5">
                                    ₹{toCr(currentPlayer.basePrice ?? 0)} Cr
                                </p>
                            </div>
                            <div className="p-2 sm:p-2.5 rounded-lg bg-emerald-50/70 border border-emerald-200">
                                <p className="text-[10px] font-medium text-[#059669]">Current Bid</p>
                                <p className="text-sm sm:text-base font-semibold text-[#059669] tabular-nums mt-0.5">
                                    ₹{toCr(currentBid)} Cr
                                </p>
                            </div>
                            <div className="p-2 sm:p-2.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] min-w-0">
                                <p className="text-[10px] font-medium text-[#64748B]">Leader</p>
                                <p className="text-xs sm:text-sm font-semibold text-[#111827] truncate mt-0.5">
                                    {highestBidder?.name || highestBidder?.id || 'No Bids'}
                                </p>
                            </div>
                        </div>

                        <PreviousFantasyTeamCard player={currentPlayer} compact />
                    </div>
                </div>
            ) : (
                <div className="py-12 text-center space-y-2 bg-[#F8FAFC] rounded-lg border border-dashed border-[#E2E8F0]">
                    <Gavel size={20} className="mx-auto text-[#64748B]" />
                    <p className="text-sm font-medium text-[#111827]">No player on the block</p>
                    <p className="text-xs text-[#64748B]">
                        Use the Control Deck to start an automatic set or manual round.
                    </p>
                </div>
            )}
        </div>
    );
};

export default AuctionPlayerPanel;
