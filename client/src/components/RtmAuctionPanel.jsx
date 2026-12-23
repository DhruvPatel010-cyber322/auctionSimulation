import React, { useEffect, useMemo, useState } from 'react';
import { Shield, Gavel, CheckCircle2, XCircle, AlertTriangle, Clock, User } from 'lucide-react';
import {
    submitRtmFormerDecision1,
    submitRtmCounter,
    submitRtmFormerFinalDecision
} from '../services/api';
import { computeRemainingMs, getServerNowMs, recordServerTimeHint } from '../utils/clockSync';
import { formatAuctionPrice } from '../utils/formatCurrency';
import TeamLogo from './TeamLogo';
import { cn } from '../lib/utils';

function getMinIncrement(currentBid) {
    if (currentBid >= 5) return 0.25;
    if (currentBid >= 2) return 0.2;
    if (currentBid >= 1) return 0.1;
    return 0.05;
}

const STAGE_META = {
    AWAITING_FORMER_DECISION_1: { step: 1, label: 'Stage 1/3 · RTM Option' },
    AWAITING_HIGHEST_BIDDER_COUNTER: { step: 2, label: 'Stage 2/3 · Final Counteroffer' },
    AWAITING_FORMER_FINAL_DECISION: { step: 3, label: 'Stage 3/3 · Final Match' }
};

function roundMoney(val) {
    return Math.round(Number(val || 0) * 100) / 100;
}

const RtmCountdownBadge = React.memo(({ decisionEndsAt, phase, fallbackDuration = 30, onExpired }) => {
    const totalMs = Math.max(1000, Number(fallbackDuration || 30) * 1000);
    const [remainingMs, setRemainingMs] = useState(() =>
        decisionEndsAt ? computeRemainingMs(decisionEndsAt) : totalMs
    );

    useEffect(() => {
        if (!decisionEndsAt) return;
        const tick = () => {
            const nextMs = computeRemainingMs(decisionEndsAt);
            setRemainingMs(nextMs);
            if (nextMs <= 0 && onExpired) onExpired();
            return nextMs;
        };
        const t0 = setTimeout(tick, 0);
        const interval = setInterval(() => {
            if (tick() <= 0) clearInterval(interval);
        }, 150);
        return () => {
            clearTimeout(t0);
            clearInterval(interval);
        };
    }, [decisionEndsAt, phase, fallbackDuration, onExpired]);

    const secondsLeft = remainingMs <= 0 ? 0 : Math.ceil(remainingMs / 1000);
    const pct = Math.max(0, Math.min(100, (remainingMs / totalMs) * 100));
    const isCritical = secondsLeft <= 5 || pct <= 20;
    const isWarning = !isCritical && (secondsLeft <= 10 || pct <= 45);

    return (
        <div
            className={cn(
                'inline-flex flex-col items-stretch gap-1 px-2.5 py-1.5 rounded-xl border w-[68px] shrink-0',
                isCritical
                    ? 'bg-red-600 border-red-600 text-white'
                    : isWarning
                    ? 'bg-amber-100 border-amber-300 text-amber-900'
                    : 'bg-emerald-50 border-emerald-200 text-emerald-800'
            )}
        >
            <div className="flex items-center justify-center gap-1 text-sm font-black tabular-nums leading-none">
                <Clock size={13} />
                <span>{secondsLeft}s</span>
            </div>
            <div className={cn('h-1.5 w-full rounded-full overflow-hidden', isCritical ? 'bg-red-400/50' : 'bg-black/10')}>
                <div
                    className={cn(
                        'h-full rounded-full transition-[width] duration-150 ease-linear',
                        isCritical ? 'bg-white' : isWarning ? 'bg-amber-500' : 'bg-emerald-500'
                    )}
                    style={{ width: `${pct}%` }}
                />
            </div>
        </div>
    );
});

const RtmAuctionPanel = ({
    tournamentId,
    rtmState,
    currentPlayer,
    teams = [],
    myTeamCode,
    onCompletedRefresh
}) => {
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState('');
    const [counterInput, setCounterInput] = useState('');
    const [expiredNotice, setExpiredNotice] = useState(false);

    const phase = rtmState?.phase || 'NONE';
    const isActive = Boolean(rtmState?.active) && Boolean(STAGE_META[phase]);

    const originalBid = Number(rtmState?.originalBid || 0);
    const minIncrease = getMinIncrement(originalBid);
    const minCounterBid = roundMoney(originalBid + minIncrease);

    useEffect(() => {
        if (rtmState?.serverTime) {
            recordServerTimeHint(rtmState.serverTime);
        }
    }, [rtmState?.serverTime]);

    useEffect(() => {
        const t = setTimeout(() => {
            setExpiredNotice(false);
            setError('');
            if (phase === 'AWAITING_HIGHEST_BIDDER_COUNTER') {
                setCounterInput(String(minCounterBid));
            }
        }, 0);
        return () => clearTimeout(t);
    }, [phase, minCounterBid, rtmState?.txId]);

    const formerCode = rtmState?.formerTeamCode;
    const highestCode = rtmState?.highestBidderCode;

    const formerTeam = useMemo(
        () => teams.find((t) => String(t.code || t.id || '').toUpperCase() === String(formerCode || '').toUpperCase()),
        [teams, formerCode]
    );
    const highestTeam = useMemo(
        () => teams.find((t) => String(t.code || t.id || '').toUpperCase() === String(highestCode || '').toUpperCase()),
        [teams, highestCode]
    );

    if (!isActive) return null;

    // Resolve authoritative hydrated player safely (never leak a mismatched currentPlayer!)
    const targetPlayerId =
        (rtmState?.player && typeof rtmState.player === 'object' ? rtmState.player._id : null) ||
        (rtmState?.playerId && typeof rtmState.playerId === 'object' ? rtmState.playerId._id : rtmState?.playerId) ||
        null;
    const hydratedRtmPlayer = rtmState?.player?.name ? rtmState.player : rtmState?.playerId?.name ? rtmState.playerId : null;
    const matchesCurrentPlayer =
        currentPlayer?.name &&
        (!targetPlayerId || String(currentPlayer._id || '') === String(targetPlayerId));
    const player = hydratedRtmPlayer || (matchesCurrentPlayer ? currentPlayer : null);

    const normalizedMyCode = myTeamCode ? String(myTeamCode).toUpperCase() : null;
    const stageInfo = STAGE_META[phase];
    const isFormerTeam = Boolean(normalizedMyCode && normalizedMyCode === String(formerCode || '').toUpperCase());
    const isHighestBidder = Boolean(normalizedMyCode && normalizedMyCode === String(highestCode || '').toUpperCase());
    const decisionTeamCode = phase === 'AWAITING_HIGHEST_BIDDER_COUNTER' ? highestCode : formerCode;
    const isMyTurn =
        (phase === 'AWAITING_FORMER_DECISION_1' && isFormerTeam) ||
        (phase === 'AWAITING_HIGHEST_BIDDER_COUNTER' && isHighestBidder) ||
        (phase === 'AWAITING_FORMER_FINAL_DECISION' && isFormerTeam);

    const decisionEndsAt = rtmState?.decisionEndsAt || null;
    const isStageExpired =
        Boolean(decisionEndsAt && new Date(decisionEndsAt).getTime() <= getServerNowMs()) || expiredNotice;

    const counterBidAmount = rtmState?.counterBidAmount != null ? Number(rtmState.counterBidAmount) : null;
    const actionAmount = phase === 'AWAITING_FORMER_FINAL_DECISION' && counterBidAmount != null ? counterBidAmount : originalBid;

    const formerPurse = formerTeam?.remainingPurse != null ? Number(formerTeam.remainingPurse) : null;
    const highestPurse = highestTeam?.remainingPurse != null ? Number(highestTeam.remainingPurse) : null;
    const parsedCounterPreview = Number.isFinite(parseFloat(counterInput)) ? roundMoney(parseFloat(counterInput)) : minCounterBid;

    const yourPurse = phase === 'AWAITING_HIGHEST_BIDDER_COUNTER' ? highestPurse : formerPurse;
    const afterActionPurse =
        yourPurse != null
            ? roundMoney(yourPurse - (phase === 'AWAITING_HIGHEST_BIDDER_COUNTER' ? parsedCounterPreview : actionAmount))
            : null;

    const handleDecision1 = async (decision) => {
        if (submitting || isStageExpired) return;
        setSubmitting(true);
        setError('');
        try {
            await submitRtmFormerDecision1(tournamentId, decision);
            if (onCompletedRefresh) onCompletedRefresh();
        } catch (err) {
            setError(err.response?.data?.message || err.message || 'Failed to submit RTM decision.');
        } finally {
            setSubmitting(false);
        }
    };

    const handleCounter = async (action) => {
        if (submitting || isStageExpired) return;
        setError('');

        if (action === 'INCREASE') {
            const val = roundMoney(parseFloat(counterInput));
            if (!Number.isFinite(val) || val < minCounterBid) {
                setError(`Counteroffer must be at least ${formatAuctionPrice(minCounterBid)}.`);
                return;
            }
            if (highestPurse != null && highestPurse < val) {
                setError(`Insufficient purse: ${highestCode} has ${formatAuctionPrice(highestPurse)}.`);
                return;
            }
        }

        setSubmitting(true);
        try {
            await submitRtmCounter(
                tournamentId,
                action,
                action === 'INCREASE' ? roundMoney(parseFloat(counterInput)) : null
            );
            if (onCompletedRefresh) onCompletedRefresh();
        } catch (err) {
            setError(err.response?.data?.message || err.message || 'Failed to submit counteroffer.');
        } finally {
            setSubmitting(false);
        }
    };

    const handleFinalDecision = async (decision) => {
        if (submitting || isStageExpired) return;
        setSubmitting(true);
        setError('');
        try {
            await submitRtmFormerFinalDecision(tournamentId, decision);
            if (onCompletedRefresh) onCompletedRefresh();
        } catch (err) {
            setError(err.response?.data?.message || err.message || 'Failed to submit final RTM decision.');
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div
            role="dialog"
            aria-modal="true"
            aria-label="Right to Match Decision"
            className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-slate-900/60 backdrop-blur-[2px] p-0 sm:p-4"
        >
            <div
                className="w-full sm:max-w-lg max-h-[92dvh] overflow-y-auto bg-white border-t-2 sm:border-2 border-amber-400 rounded-t-3xl sm:rounded-2xl shadow-2xl"
                style={{ paddingBottom: 'max(0.85rem, env(safe-area-inset-bottom))' }}
            >
                {/* Drag handle on mobile */}
                <div className="sm:hidden flex justify-center pt-2 pb-0.5 bg-amber-50">
                    <div className="w-10 h-1 rounded-full bg-amber-300" />
                </div>

                {/* Header: Player Identity + Synchronized Countdown */}
                <div className="px-4 pt-2.5 sm:pt-3.5 pb-3 bg-amber-50/90 border-b border-amber-200 flex items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-xl bg-white border border-amber-300 overflow-hidden flex items-center justify-center shrink-0">
                            {player?.image ? (
                                <img
                                    src={player.image}
                                    alt={player.name}
                                    className="w-full h-full object-cover"
                                />
                            ) : (
                                <User size={24} className="text-amber-600/70" />
                            )}
                        </div>
                        <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5 mb-0.5">
                                <span className="text-[10px] font-black uppercase tracking-wider text-amber-800 inline-flex items-center gap-1">
                                    <Shield size={11} /> RTM
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-white border border-amber-200 text-[10px] font-bold text-amber-900">
                                    {stageInfo.label}
                                </span>
                            </div>
                            <h3 className="text-base sm:text-lg font-black text-slate-900 truncate leading-tight">
                                {player?.name || 'Syncing player details...'}
                            </h3>
                            <p className="text-[11px] font-semibold text-slate-600 truncate">
                                {[player?.role, player?.country].filter(Boolean).join(' · ') || 'Right to Match Decision'}
                            </p>
                        </div>
                    </div>

                    <RtmCountdownBadge
                        decisionEndsAt={decisionEndsAt}
                        phase={phase}
                        fallbackDuration={rtmState?.decisionDurationSeconds || 30}
                        onExpired={() => setExpiredNotice(true)}
                    />
                </div>

                <div className="px-4 pt-3 space-y-2.5">
                    {/* Decision Turn Banner */}
                    <div
                        className={cn(
                            'px-3 py-1.5 rounded-xl border text-xs font-bold flex items-center justify-between gap-2',
                            isMyTurn
                                ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                                : 'bg-slate-50 border-slate-200 text-slate-700'
                        )}
                    >
                        <span>
                            {isMyTurn
                                ? `Your turn (${decisionTeamCode}) — decide before timer ends`
                                : `Pending decision: ${decisionTeamCode}`}
                        </span>
                        {!isMyTurn && (
                            <span className="text-[10px] font-black uppercase tracking-wider px-1.5 py-0.5 rounded bg-white border border-slate-200 shrink-0">
                                Waiting
                            </span>
                        )}
                    </div>

                    {/* Clear Bid vs Final Counteroffer Summary */}
                    <div className="grid grid-cols-2 gap-2">
                        <div
                            className={cn(
                                'rounded-xl p-2.5 border',
                                phase !== 'AWAITING_FORMER_FINAL_DECISION'
                                    ? 'bg-amber-50 border-amber-300'
                                    : 'bg-slate-50 border-slate-200'
                            )}
                        >
                            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 leading-none">
                                Original Bid ({highestCode})
                            </p>
                            <p className="text-lg font-black text-slate-900 tabular-nums mt-1 leading-none">
                                {formatAuctionPrice(originalBid)}
                            </p>
                        </div>

                        <div
                            className={cn(
                                'rounded-xl p-2.5 border',
                                phase === 'AWAITING_FORMER_FINAL_DECISION'
                                    ? 'bg-amber-50 border-amber-400 ring-1 ring-amber-300'
                                    : 'bg-slate-50 border-slate-200'
                            )}
                        >
                            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 leading-none">
                                {phase === 'AWAITING_FORMER_FINAL_DECISION'
                                    ? 'Final Counteroffer'
                                    : phase === 'AWAITING_HIGHEST_BIDDER_COUNTER'
                                    ? 'Min Counteroffer'
                                    : 'Counteroffer'}
                            </p>
                            <p className={cn('text-lg font-black tabular-nums mt-1 leading-none', phase === 'AWAITING_FORMER_FINAL_DECISION' ? 'text-amber-900' : 'text-slate-700')}>
                                {phase === 'AWAITING_FORMER_FINAL_DECISION' && counterBidAmount != null
                                    ? formatAuctionPrice(counterBidAmount)
                                    : phase === 'AWAITING_HIGHEST_BIDDER_COUNTER'
                                    ? formatAuctionPrice(minCounterBid)
                                    : 'Pending'}
                            </p>
                        </div>
                    </div>

                    {/* Two-Team Purse & RTM Strip */}
                    <div className="grid grid-cols-2 gap-2 text-[11px]">
                        <div className="bg-slate-50 rounded-xl px-2.5 py-2 border border-slate-200 flex items-center gap-2 min-w-0">
                            <TeamLogo code={formerCode} src={formerTeam?.logo} className="w-6 h-6 object-contain shrink-0" />
                            <div className="min-w-0 flex-1">
                                <p className="text-[9px] uppercase text-slate-400 font-bold leading-none">Previous Team</p>
                                <p className="font-bold text-slate-900 truncate">{formerCode}</p>
                                <p className="text-[10px] font-semibold text-amber-800 tabular-nums truncate">
                                    {formerTeam?.remainingRtmCards ?? '—'} RTM · {formerPurse != null ? formatAuctionPrice(formerPurse) : '—'}
                                </p>
                            </div>
                        </div>

                        <div className="bg-slate-50 rounded-xl px-2.5 py-2 border border-slate-200 flex items-center gap-2 min-w-0">
                            <TeamLogo code={highestCode} src={highestTeam?.logo} className="w-6 h-6 object-contain shrink-0" />
                            <div className="min-w-0 flex-1">
                                <p className="text-[9px] uppercase text-slate-400 font-bold leading-none">Highest Bidder</p>
                                <p className="font-bold text-slate-900 truncate">{highestCode}</p>
                                <p className="text-[10px] font-semibold text-emerald-700 tabular-nums truncate">
                                    Purse: {highestPurse != null ? formatAuctionPrice(highestPurse) : '—'}
                                </p>
                            </div>
                        </div>
                    </div>

                    {/* Projected Remaining Purse for Active Decision Team */}
                    {isMyTurn && yourPurse != null && afterActionPurse != null && (
                        <div className="px-3 py-1.5 rounded-xl bg-slate-900 text-white text-[11px] flex items-center justify-between gap-2 tabular-nums">
                            <span>Your purse: <strong>{formatAuctionPrice(yourPurse)}</strong></span>
                            <span>
                                {phase === 'AWAITING_HIGHEST_BIDDER_COUNTER' ? 'After raise: ' : 'After matching: '}
                                <strong className={afterActionPurse < 0 ? 'text-red-400' : 'text-emerald-400'}>
                                    {afterActionPurse < 0 ? 'Insufficient' : formatAuctionPrice(afterActionPurse)}
                                </strong>
                            </span>
                        </div>
                    )}

                    {error && (
                        <div className="px-2.5 py-1.5 rounded-lg bg-red-50 border border-red-200 text-red-700 text-[11px] font-semibold flex items-center gap-1.5">
                            <AlertTriangle size={13} className="shrink-0" />
                            <span className="break-words min-w-0">{error}</span>
                        </div>
                    )}

                    {isStageExpired && (
                        <div className="px-2.5 py-1.5 rounded-lg bg-amber-100 border border-amber-300 text-amber-900 text-[11px] font-semibold flex items-center gap-1.5">
                            <Clock size={13} className="shrink-0" />
                            <span>Timer ended — resolving automatically...</span>
                        </div>
                    )}

                    {/* Action Buttons */}
                    {phase === 'AWAITING_FORMER_DECISION_1' && (
                        <div>
                            {isFormerTeam ? (
                                <div className="grid grid-cols-2 gap-2">
                                    <button
                                        type="button"
                                        disabled={submitting || isStageExpired}
                                        onClick={() => handleDecision1('ACCEPT')}
                                        className="min-h-[48px] px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-1.5"
                                    >
                                        <CheckCircle2 size={16} className="shrink-0" />
                                        <span className="truncate">Use RTM ({formatAuctionPrice(originalBid)})</span>
                                    </button>
                                    <button
                                        type="button"
                                        disabled={submitting || isStageExpired}
                                        onClick={() => handleDecision1('DECLINE')}
                                        className="min-h-[48px] px-3 rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-1.5"
                                    >
                                        <XCircle size={16} className="shrink-0" />
                                        <span>Decline RTM</span>
                                    </button>
                                </div>
                            ) : (
                                <p className="text-xs font-semibold text-slate-600 text-center py-2 bg-slate-50 rounded-xl border border-slate-200">
                                    Waiting for <strong>{formerCode}</strong> to use or decline RTM at {formatAuctionPrice(originalBid)}.
                                </p>
                            )}
                        </div>
                    )}

                    {phase === 'AWAITING_HIGHEST_BIDDER_COUNTER' && (
                        <div>
                            {isHighestBidder ? (
                                <div className="space-y-2">
                                    <div className="flex items-center gap-2">
                                        <input
                                            type="number"
                                            step="0.05"
                                            min={minCounterBid}
                                            disabled={submitting || isStageExpired}
                                            value={counterInput}
                                            onChange={(e) => setCounterInput(e.target.value)}
                                            aria-label="Final counteroffer amount in Crores"
                                            className="w-24 sm:w-28 min-h-[48px] px-2.5 rounded-xl border border-slate-300 text-sm font-bold text-slate-900 tabular-nums"
                                        />
                                        <button
                                            type="button"
                                            disabled={submitting || isStageExpired}
                                            onClick={() => handleCounter('INCREASE')}
                                            className="flex-1 min-h-[48px] px-3 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-1.5"
                                        >
                                            <Gavel size={16} className="shrink-0" />
                                            <span className="truncate">Raise to {formatAuctionPrice(parsedCounterPreview)}</span>
                                        </button>
                                    </div>
                                    <button
                                        type="button"
                                        disabled={submitting || isStageExpired}
                                        onClick={() => handleCounter('DECLINE')}
                                        className="w-full min-h-[42px] px-3 rounded-xl bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-800 font-bold text-xs"
                                    >
                                        Keep {formatAuctionPrice(originalBid)} &amp; Yield to {formerCode}
                                    </button>
                                </div>
                            ) : (
                                <p className="text-xs font-semibold text-slate-600 text-center py-2 bg-slate-50 rounded-xl border border-slate-200">
                                    {formerCode} exercised RTM! Waiting for <strong>{highestCode}</strong> counteroffer (min {formatAuctionPrice(minCounterBid)}).
                                </p>
                            )}
                        </div>
                    )}

                    {phase === 'AWAITING_FORMER_FINAL_DECISION' && (
                        <div>
                            {isFormerTeam ? (
                                <div className="grid grid-cols-2 gap-2">
                                    <button
                                        type="button"
                                        disabled={submitting || isStageExpired || (afterActionPurse != null && afterActionPurse < 0)}
                                        onClick={() => handleFinalDecision('ACCEPT')}
                                        className="min-h-[48px] px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-1.5"
                                    >
                                        <CheckCircle2 size={16} className="shrink-0" />
                                        <span className="truncate">Match {formatAuctionPrice(counterBidAmount)}</span>
                                    </button>
                                    <button
                                        type="button"
                                        disabled={submitting || isStageExpired}
                                        onClick={() => handleFinalDecision('REJECT')}
                                        className="min-h-[48px] px-3 rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-1.5"
                                    >
                                        <XCircle size={16} className="shrink-0" />
                                        <span>Decline RTM</span>
                                    </button>
                                </div>
                            ) : (
                                <p className="text-xs font-semibold text-slate-600 text-center py-2 bg-slate-50 rounded-xl border border-slate-200">
                                    Waiting for <strong>{formerCode}</strong> to match or decline {formatAuctionPrice(counterBidAmount)}.
                                </p>
                            )}
                        </div>
                    )}

                    {/* Authoritative Stage Timeout Rule */}
                    <p className="text-[11px] leading-snug text-slate-500 text-center px-1 pt-0.5">
                        {phase === 'AWAITING_FORMER_DECISION_1' && (
                            <>Timeout: <strong>{formerCode}</strong> declines RTM; <strong>{highestCode}</strong> wins at {formatAuctionPrice(originalBid)} (0 RTM used).</>
                        )}
                        {phase === 'AWAITING_HIGHEST_BIDDER_COUNTER' && (
                            <>Timeout: <strong>{highestCode}</strong> yields; <strong>{formerCode}</strong> wins via RTM at {formatAuctionPrice(originalBid)} (1 RTM used).</>
                        )}
                        {phase === 'AWAITING_FORMER_FINAL_DECISION' && (
                            <>Timeout: <strong>{formerCode}</strong> declines counter; <strong>{highestCode}</strong> wins at {formatAuctionPrice(counterBidAmount)} (0 RTM used).</>
                        )}
                    </p>
                </div>
            </div>
        </div>
    );
};

export default RtmAuctionPanel;
