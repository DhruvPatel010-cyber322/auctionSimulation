import React, { useEffect, useState } from 'react';
import { Clock, Gavel, Globe, User, Coins, CheckCircle2, Layers } from 'lucide-react';
import StatusBadge from './StatusBadge';
import { toCr } from '../../utils/formatCurrency';
import { cn } from '../../lib/utils';

function computeTransitionSecondsLeft(setState = {}, fallbackTransitionTimer = 0) {
    if (setState.status === 'PAUSED_TRANSITION' && setState.remainingTransitionTime != null) {
        return Math.max(0, Math.ceil(Number(setState.remainingTransitionTime) / 1000));
    }
    if (setState.status === 'TRANSITION' && setState.transitionEndsAt) {
        return Math.max(0, Math.ceil((new Date(setState.transitionEndsAt) - Date.now()) / 1000));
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
            return Math.max(0, Math.ceil((new Date(auctionState.timerEndsAt) - Date.now()) / 1000));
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
        const update = () => setBidSeconds(Math.max(0, Math.ceil((new Date(auctionState.timerEndsAt) - Date.now()) / 1000)));
        const initId = setTimeout(update, 0);
        const interval = setInterval(update, 200);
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
                'px-4 py-2 rounded-xl border flex items-center gap-2.5 tabular-nums',
                isLowTimer
                    ? 'bg-red-500/15 border-red-500/40 text-red-300'
                    : isPaused
                    ? 'bg-amber-500/15 border-amber-500/30 text-amber-300'
                    : isTransition
                    ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                    : 'bg-admin-navy border-white/10 text-white'
            )}
        >
            <Clock size={16} />
            <div className="text-right">
                <p className="text-[9px] uppercase tracking-wider opacity-75">
                    {isTransition ? (isPausedTransition ? 'Transition Paused' : 'Next Player') : 'Bid Timer'}
                </p>
                <span className="text-xl font-bold leading-none">{activeTimerVal}s</span>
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
        <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-6 space-y-5">
            {/* Status & Timer Header */}
            <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-white/[0.07]">
                <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-xl bg-admin-green/15 border border-admin-green/30 flex items-center justify-center text-admin-green">
                        <Gavel size={17} />
                    </div>
                    <div>
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                            Live Auction Stage
                        </p>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2">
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
                    </div>
                </div>

                <AdminTimerBadge
                    auctionState={auctionState}
                    fallbackTimer={timer}
                    fallbackTransitionTimer={transitionTimer}
                />
            </div>

            {/* Set Progress Ribbon */}
            {setState.currentSetNumber != null && totalSet > 0 && (
                <div className="p-3.5 rounded-xl bg-admin-navy-light border border-white/[0.07] space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-white inline-flex items-center gap-1.5">
                            <Layers size={13} className="text-admin-green" />
                            Set {setState.currentSetNumber} — {setState.currentSetName}
                        </span>
                        <span className="text-slate-300 tabular-nums font-medium">
                            {processedSet} / {totalSet} Processed · Sold {setState.soldCount || 0} · Unsold {setState.unsoldCount || 0} · Remaining {setState.remainingPlayersCount || 0}
                        </span>
                    </div>
                    <div className="h-2 rounded-full bg-admin-navy overflow-hidden border border-white/[0.05]">
                        <div
                            className="h-full bg-admin-green transition-all duration-300"
                            style={{ width: `${pct}%` }}
                        />
                    </div>
                </div>
            )}

            {/* Result Transition Banner */}
            {isTransition && setState.lastResult?.playerName && (
                <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-300">
                            Result Recorded · Nominating Next Player Soon
                        </p>
                        <p className="text-sm font-bold text-white mt-0.5">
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
                <div className="p-4 rounded-xl bg-blue-500/10 border border-blue-500/30 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold text-blue-200 inline-flex items-center gap-1.5">
                            <CheckCircle2 size={15} className="text-admin-green" />
                            Set {setState.currentSetNumber} ({setState.currentSetName}) Completed
                        </span>
                        <StatusBadge label="Waiting for Admin: Start Next Set" variant="gold" />
                    </div>
                    <p className="text-xs text-slate-300 tabular-nums">
                        Processed {setState.processedPlayersCount || 0} players · Sold: {setState.soldCount || 0} · Unsold: {setState.unsoldCount || 0}
                    </p>
                    {Array.isArray(setState.completedResults) && setState.completedResults.length > 0 && (
                        <div className="max-h-32 overflow-y-auto space-y-1 pt-1">
                            {setState.completedResults.map((r, idx) => (
                                <div key={`${r.playerId}-${idx}`} className="flex items-center justify-between text-xs px-2.5 py-1.5 rounded-lg bg-admin-navy/80 border border-white/[0.05]">
                                    <span className="text-white font-medium">{r.playerName}</span>
                                    <span className={r.outcome === 'SOLD' ? 'text-admin-green font-semibold tabular-nums' : 'text-red-300 font-semibold'}>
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
                <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-center">
                    <div className="md:col-span-4 flex justify-center">
                        {currentPlayer.image ? (
                            <img
                                src={currentPlayer.image}
                                alt={currentPlayer.name}
                                className="w-36 h-36 rounded-2xl object-cover bg-admin-navy border border-white/10"
                            />
                        ) : (
                            <div className="w-36 h-36 rounded-2xl bg-admin-navy border border-white/10 flex items-center justify-center text-slate-500">
                                <User size={44} />
                            </div>
                        )}
                    </div>

                    <div className="md:col-span-8 space-y-4">
                        <div>
                            <h3 className="text-2xl font-bold text-white tracking-tight">
                                {currentPlayer.name}
                            </h3>
                            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-300">
                                <StatusBadge label={currentPlayer.role || 'Player'} variant="blue" />
                                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-admin-navy border border-white/10 text-xs">
                                    <Globe size={11} className="text-slate-400" />
                                    {currentPlayer.country || 'Unknown'}
                                </span>
                                {(currentPlayer.isOverseas || (currentPlayer.country && currentPlayer.country !== 'India' && currentPlayer.country !== 'IND')) && (
                                    <StatusBadge label="Overseas" variant="gold" />
                                )}
                            </div>
                        </div>

                        <div className="grid grid-cols-3 gap-3">
                            <div className="p-3 rounded-xl bg-admin-navy-light border border-white/[0.06]">
                                <p className="text-[10px] uppercase tracking-wider text-slate-400">Base Price</p>
                                <p className="text-sm font-bold text-slate-200 tabular-nums mt-0.5">
                                    ₹{toCr(currentPlayer.basePrice ?? 0)} Cr
                                </p>
                            </div>
                            <div className="p-3 rounded-xl bg-admin-navy-light border border-admin-green/25">
                                <p className="text-[10px] uppercase tracking-wider text-slate-400 flex items-center gap-1">
                                    <Coins size={10} className="text-admin-green" /> Current Bid
                                </p>
                                <p className="text-lg font-bold text-admin-green tabular-nums mt-0.5">
                                    ₹{toCr(currentBid)} Cr
                                </p>
                            </div>
                            <div className="p-3 rounded-xl bg-admin-navy-light border border-white/[0.06]">
                                <p className="text-[10px] uppercase tracking-wider text-slate-400">Highest Bidder</p>
                                <p className="text-sm font-bold text-admin-gold truncate mt-0.5">
                                    {highestBidder?.name || highestBidder?.id || 'No Bids Yet'}
                                </p>
                            </div>
                        </div>
                    </div>
                </div>
            ) : (
                <div className="py-10 text-center space-y-2 bg-admin-navy-light/50 rounded-2xl border border-dashed border-white/10">
                    <p className="text-sm font-semibold text-slate-300">No player currently on the block</p>
                    <p className="text-xs text-slate-500">
                        Select a set and click Start Selected Set or Start Next Set in the Control Panel.
                    </p>
                </div>
            )}
        </div>
    );
};

export default AuctionPlayerPanel;

