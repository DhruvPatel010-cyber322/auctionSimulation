import React, { useEffect, useMemo, useState } from 'react';
import { Shield, Gavel, CheckCircle2, XCircle, AlertTriangle, Clock } from 'lucide-react';
import {
    submitRtmFormerDecision1,
    submitRtmCounter,
    submitRtmFormerFinalDecision
} from '../services/api';
import { computeRemainingMs, getServerNowMs, recordServerTimeHint } from '../utils/clockSync';
import TeamLogo from './TeamLogo';
import { cn } from '../lib/utils';

function getMinIncrement(currentBid) {
    if (currentBid >= 5) return 0.25;
    if (currentBid >= 2) return 0.2;
    if (currentBid >= 1) return 0.1;
    return 0.05;
}

const STAGE_META = {
    AWAITING_FORMER_DECISION_1: { step: 1, short: 'Stage 1/3 · RTM Option' },
    AWAITING_HIGHEST_BIDDER_COUNTER: { step: 2, short: 'Stage 2/3 · Counter-Bid' },
    AWAITING_FORMER_FINAL_DECISION: { step: 3, short: 'Stage 3/3 · Final Match' }
};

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
                'inline-flex flex-col items-stretch gap-1 px-2.5 py-1.5 rounded-xl border min-w-[58px] shrink-0',
                isCritical
                    ? 'bg-red-600 border-red-600 text-white'
                    : isWarning
                    ? 'bg-amber-100 border-amber-300 text-amber-900'
                    : 'bg-emerald-50 border-emerald-200 text-emerald-800'
            )}
        >
            <div className="flex items-center justify-center gap-1 text-xs font-black tabular-nums leading-none">
                <Clock size={12} />
                <span>{secondsLeft}s</span>
            </div>
            <div className={cn('h-1 w-full rounded-full overflow-hidden', isCritical ? 'bg-red-400/50' : 'bg-black/10')}>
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
    const minCounterBid = Math.round((originalBid + minIncrease) * 100) / 100;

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

    const normalizedMyCode = myTeamCode ? String(myTeamCode).toUpperCase() : null;
    const player = rtmState?.player || currentPlayer;
    const stageInfo = STAGE_META[phase];

    const isFormerTeam = normalizedMyCode && normalizedMyCode === String(formerCode || '').toUpperCase();
    const isHighestBidder = normalizedMyCode && normalizedMyCode === String(highestCode || '').toUpperCase();

    const decisionEndsAt = rtmState?.decisionEndsAt || null;
    const isStageExpired =
        Boolean(decisionEndsAt && new Date(decisionEndsAt).getTime() <= getServerNowMs()) || expiredNotice;
    const decisionTeamCode = phase === 'AWAITING_HIGHEST_BIDDER_COUNTER' ? highestCode : formerCode;
    const displayedPrice = phase === 'AWAITING_FORMER_FINAL_DECISION' ? rtmState.counterBidAmount : originalBid;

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
            const val = Math.round(parseFloat(counterInput) * 100) / 100;
            if (!Number.isFinite(val) || val < minCounterBid) {
                setError(`Counter bid must be at least ₹${minCounterBid} Cr.`);
                return;
            }
            if (highestTeam && highestTeam.remainingPurse < val) {
                setError(`Insufficient purse: ${highestCode} has ₹${highestTeam.remainingPurse} Cr.`);
                return;
            }
        }

        setSubmitting(true);
        try {
            await submitRtmCounter(
                tournamentId,
                action,
                action === 'INCREASE' ? Number(counterInput) : null
            );
            if (onCompletedRefresh) onCompletedRefresh();
        } catch (err) {
            setError(err.response?.data?.message || err.message || 'Failed to submit counter bid.');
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
            className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-slate-900/55 backdrop-blur-[2px] p-0 sm:p-4"
        >
            <div
                className="w-full sm:max-w-lg bg-amber-50 border-t-2 sm:border-2 border-amber-400 rounded-t-3xl sm:rounded-2xl shadow-2xl overflow-hidden"
                style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
            >
                {/* Drag handle on mobile */}
                <div className="sm:hidden flex justify-center pt-2 pb-1">
                    <div className="w-10 h-1 rounded-full bg-amber-300" />
                </div>

                <div className="px-4 pt-2 sm:pt-3.5 pb-3 space-y-2.5">
                    {/* Compact Header: Player + Price + Calibrated Timer */}
                    <div className="flex items-center justify-between gap-2.5">
                        <div className="flex items-center gap-2.5 min-w-0">
                            {player?.image && (
                                <img
                                    src={player.image}
                                    alt={player.name}
                                    className="w-10 h-10 rounded-full object-cover border border-amber-300 bg-white shrink-0"
                                />
                            )}
                            <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-[10px] font-black uppercase tracking-wider text-amber-800 inline-flex items-center gap-1">
                                        <Shield size={11} /> RTM
                                    </span>
                                    <span className="px-1.5 py-0.5 rounded bg-white border border-amber-200 text-[10px] font-bold text-amber-900">
                                        {stageInfo.short}
                                    </span>
                                </div>
                                <h3 className="text-base font-black text-slate-900 truncate leading-tight">
                                    {player?.name || 'Player'}
                                </h3>
                            </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                            <div className="text-right">
                                <p className="text-[10px] font-semibold text-amber-900/75 leading-none">
                                    Turn: <strong>{decisionTeamCode}</strong>
                                </p>
                                <p className="text-base font-black text-slate-900 tabular-nums leading-tight">
                                    ₹{displayedPrice} Cr
                                </p>
                            </div>
                            <RtmCountdownBadge
                                decisionEndsAt={decisionEndsAt}
                                phase={phase}
                                fallbackDuration={rtmState?.decisionDurationSeconds || 30}
                                onExpired={() => setExpiredNotice(true)}
                            />
                        </div>
                    </div>

                    {/* Compact Two-Team Strip */}
                    <div className="grid grid-cols-2 gap-2 text-[11px]">
                        <div className="bg-white/95 rounded-xl px-2.5 py-2 border border-amber-200 flex items-center gap-2 min-w-0">
                            <TeamLogo code={formerCode} src={formerTeam?.logo} className="w-6 h-6 object-contain shrink-0" />
                            <div className="min-w-0 flex-1">
                                <p className="text-[9px] uppercase text-slate-400 font-bold leading-none">Former</p>
                                <p className="font-bold text-slate-900 truncate">{formerCode}</p>
                                <p className="text-[10px] font-semibold text-amber-700 tabular-nums truncate">
                                    {formerTeam?.remainingRtmCards ?? '—'} RTM · ₹{formerTeam?.remainingPurse ?? '—'} Cr
                                </p>
                            </div>
                        </div>

                        <div className="bg-white/95 rounded-xl px-2.5 py-2 border border-amber-200 flex items-center gap-2 min-w-0">
                            <TeamLogo code={highestCode} src={highestTeam?.logo} className="w-6 h-6 object-contain shrink-0" />
                            <div className="min-w-0 flex-1">
                                <p className="text-[9px] uppercase text-slate-400 font-bold leading-none">Highest Bid</p>
                                <p className="font-bold text-slate-900 truncate">{highestCode}</p>
                                <p className="text-[10px] font-semibold text-emerald-700 tabular-nums truncate">
                                    ₹{originalBid} Cr · Purse ₹{highestTeam?.remainingPurse ?? '—'}
                                </p>
                            </div>
                        </div>
                    </div>

                    {error && (
                        <div className="px-2.5 py-1.5 rounded-lg bg-red-100 border border-red-200 text-red-700 text-[11px] font-semibold flex items-center gap-1.5">
                            <AlertTriangle size={13} className="shrink-0" />
                            <span className="truncate">{error}</span>
                        </div>
                    )}

                    {isStageExpired && (
                        <div className="px-2.5 py-1.5 rounded-lg bg-amber-100 border border-amber-300 text-amber-900 text-[11px] font-semibold flex items-center gap-1.5">
                            <Clock size={13} className="shrink-0" />
                            <span>Timer ended — finalizing automatically...</span>
                        </div>
                    )}

                    {/* Action Deck (Always Visible Alongside Header & Teams) */}
                    {phase === 'AWAITING_FORMER_DECISION_1' && (
                        <div className="bg-white rounded-xl p-2.5 border border-amber-200">
                            {isFormerTeam ? (
                                <div className="grid grid-cols-2 gap-2">
                                    <button
                                        type="button"
                                        disabled={submitting || isStageExpired}
                                        onClick={() => handleDecision1('ACCEPT')}
                                        className="min-h-[44px] px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-1.5"
                                    >
                                        <CheckCircle2 size={15} /> Use RTM (₹{originalBid})
                                    </button>
                                    <button
                                        type="button"
                                        disabled={submitting || isStageExpired}
                                        onClick={() => handleDecision1('DECLINE')}
                                        className="min-h-[44px] px-3 rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-1.5"
                                    >
                                        <XCircle size={15} /> Decline
                                    </button>
                                </div>
                            ) : (
                                <p className="text-xs font-semibold text-amber-900 text-center py-1">
                                    Waiting for <strong>{formerCode}</strong> to use or decline RTM at ₹{originalBid} Cr...
                                </p>
                            )}
                        </div>
                    )}

                    {phase === 'AWAITING_HIGHEST_BIDDER_COUNTER' && (
                        <div className="bg-white rounded-xl p-2.5 border border-amber-200">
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
                                            aria-label="Counter bid amount in Crores"
                                            className="w-24 sm:w-28 min-h-[44px] px-2.5 rounded-xl border border-slate-300 text-sm font-bold text-slate-900 tabular-nums"
                                        />
                                        <button
                                            type="button"
                                            disabled={submitting || isStageExpired}
                                            onClick={() => handleCounter('INCREASE')}
                                            className="flex-1 min-h-[44px] px-3 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-1.5"
                                        >
                                            <Gavel size={15} /> Raise (Min ₹{minCounterBid})
                                        </button>
                                    </div>
                                    <button
                                        type="button"
                                        disabled={submitting || isStageExpired}
                                        onClick={() => handleCounter('DECLINE')}
                                        className="w-full min-h-[40px] px-3 rounded-xl bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-800 font-bold text-xs"
                                    >
                                        Keep Price &amp; Yield to {formerCode}
                                    </button>
                                </div>
                            ) : (
                                <p className="text-xs font-semibold text-amber-900 text-center py-1">
                                    {formerCode} exercised RTM! Waiting for <strong>{highestCode}</strong> counter-bid...
                                </p>
                            )}
                        </div>
                    )}

                    {phase === 'AWAITING_FORMER_FINAL_DECISION' && (
                        <div className="bg-white rounded-xl p-2.5 border border-amber-200">
                            {isFormerTeam ? (
                                <div className="grid grid-cols-2 gap-2">
                                    <button
                                        type="button"
                                        disabled={submitting || isStageExpired}
                                        onClick={() => handleFinalDecision('ACCEPT')}
                                        className="min-h-[44px] px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-1.5"
                                    >
                                        <CheckCircle2 size={15} /> Match ₹{rtmState.counterBidAmount}
                                    </button>
                                    <button
                                        type="button"
                                        disabled={submitting || isStageExpired}
                                        onClick={() => handleFinalDecision('REJECT')}
                                        className="min-h-[44px] px-3 rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-1.5"
                                    >
                                        <XCircle size={15} /> Decline
                                    </button>
                                </div>
                            ) : (
                                <p className="text-xs font-semibold text-amber-900 text-center py-1">
                                    Waiting for <strong>{formerCode}</strong> final decision on ₹{rtmState.counterBidAmount} Cr...
                                </p>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default RtmAuctionPanel;
