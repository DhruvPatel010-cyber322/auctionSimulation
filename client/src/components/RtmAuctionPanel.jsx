import React, { useEffect, useMemo, useState } from 'react';
import { Shield, Gavel, CheckCircle2, XCircle, AlertTriangle, Clock } from 'lucide-react';
import {
    submitRtmFormerDecision1,
    submitRtmCounter,
    submitRtmFormerFinalDecision
} from '../services/api';
import TeamLogo from './TeamLogo';
import { cn } from '../lib/utils';

function getMinIncrement(currentBid) {
    if (currentBid >= 5) return 0.25;
    if (currentBid >= 2) return 0.20;
    if (currentBid >= 1) return 0.10;
    return 0.05;
}

const STAGE_META = {
    AWAITING_FORMER_DECISION_1: { step: 1, label: 'Stage 1 of 3 · Initial RTM Option' },
    AWAITING_HIGHEST_BIDDER_COUNTER: { step: 2, label: 'Stage 2 of 3 · Counter-Bid Option' },
    AWAITING_FORMER_FINAL_DECISION: { step: 3, label: 'Stage 3 of 3 · Final Match Decision' }
};

function computeSecondsRemaining(decisionEndsAt, fallbackDuration = 30) {
    if (!decisionEndsAt) return Number(fallbackDuration || 30);
    return Math.max(0, Math.ceil((new Date(decisionEndsAt).getTime() - Date.now()) / 1000));
}

const RtmCountdownBadge = React.memo(({ decisionEndsAt, phase, fallbackDuration = 30, onExpired }) => {
    const [secondsLeft, setSecondsLeft] = useState(() =>
        computeSecondsRemaining(decisionEndsAt, fallbackDuration)
    );

    useEffect(() => {
        if (!decisionEndsAt) return;
        const tick = () => {
            const next = computeSecondsRemaining(decisionEndsAt, fallbackDuration);
            setSecondsLeft(next);
            if (next <= 0 && onExpired) onExpired();
            return next;
        };
        const t0 = setTimeout(tick, 0);
        const interval = setInterval(() => {
            if (tick() <= 0) clearInterval(interval);
        }, 200);
        return () => {
            clearTimeout(t0);
            clearInterval(interval);
        };
    }, [decisionEndsAt, phase, fallbackDuration, onExpired]);

    const isLow = secondsLeft <= 8;

    return (
        <div
            className={cn(
                'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-black tabular-nums',
                isLow
                    ? 'bg-red-100 border-red-300 text-red-700 animate-pulse'
                    : 'bg-amber-100 border-amber-300 text-amber-900'
            )}
        >
            <Clock size={14} />
            <span>{secondsLeft}s</span>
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
        () => teams.find((t) => (t.code || t.id)?.toUpperCase() === formerCode),
        [teams, formerCode]
    );
    const highestTeam = useMemo(
        () => teams.find((t) => (t.code || t.id)?.toUpperCase() === highestCode),
        [teams, highestCode]
    );

    if (!isActive) return null;

    const normalizedMyCode = myTeamCode ? String(myTeamCode).toUpperCase() : null;
    const player = rtmState?.player || currentPlayer;
    const stageInfo = STAGE_META[phase];

    const isFormerTeam = normalizedMyCode && normalizedMyCode === formerCode;
    const isHighestBidder = normalizedMyCode && normalizedMyCode === highestCode;

    const decisionEndsAt = rtmState?.decisionEndsAt || null;
    const isStageExpired = Boolean(decisionEndsAt && new Date(decisionEndsAt).getTime() <= Date.now()) || expiredNotice;
    const decisionTeamCode = phase === 'AWAITING_HIGHEST_BIDDER_COUNTER' ? highestCode : formerCode;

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
            role="region"
            aria-label="Right to Match Decision"
            className="bg-amber-50 border-2 border-amber-300 rounded-2xl p-4 sm:p-5 shadow-md space-y-4"
        >
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                    {player?.image && (
                        <img
                            src={player.image}
                            alt={player.name}
                            className="w-11 h-11 rounded-full object-cover border border-amber-300 bg-white shrink-0"
                        />
                    )}
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[10px] font-black uppercase tracking-widest text-amber-800 inline-flex items-center gap-1">
                                <Shield size={12} /> Right To Match (RTM)
                            </span>
                            <span className="px-2 py-0.5 rounded-full bg-white border border-amber-200 text-[10px] font-bold text-amber-800">
                                {stageInfo.label}
                            </span>
                        </div>
                        <h3 className="text-lg font-black text-gray-900 truncate mt-0.5">
                            {player?.name || 'Player'}
                        </h3>
                    </div>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                    <div className="text-right text-xs">
                        <p className="text-gray-500">Decision Maker: <strong className="text-gray-900">{decisionTeamCode}</strong></p>
                        <p className="text-sm font-black text-gray-900 tabular-nums">
                            Current Price: ₹{phase === 'AWAITING_FORMER_FINAL_DECISION' ? rtmState.counterBidAmount : originalBid} Cr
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

            {/* Teams Context Strip */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                <div className="bg-white/90 rounded-xl p-2.5 border border-amber-200 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                        <TeamLogo code={formerCode} src={formerTeam?.logo} className="w-6 h-6 object-contain shrink-0" />
                        <div className="min-w-0">
                            <p className="text-[10px] uppercase text-gray-500 font-semibold">Former Team</p>
                            <p className="font-bold text-gray-900 truncate">{formerTeam?.name || formerCode}</p>
                        </div>
                    </div>
                    <div className="text-right shrink-0">
                        <p className="font-bold text-amber-700 tabular-nums">{formerTeam?.remainingRtmCards ?? '—'} RTM Left</p>
                        <p className="text-emerald-700 font-semibold tabular-nums">₹{formerTeam?.remainingPurse ?? '—'} Cr</p>
                    </div>
                </div>

                <div className="bg-white/90 rounded-xl p-2.5 border border-amber-200 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                        <TeamLogo code={highestCode} src={highestTeam?.logo} className="w-6 h-6 object-contain shrink-0" />
                        <div className="min-w-0">
                            <p className="text-[10px] uppercase text-gray-500 font-semibold">Highest Bidder</p>
                            <p className="font-bold text-gray-900 truncate">{highestTeam?.name || highestCode}</p>
                        </div>
                    </div>
                    <div className="text-right shrink-0">
                        <p className="font-bold text-gray-900 tabular-nums">Bid ₹{originalBid} Cr</p>
                        <p className="text-emerald-700 font-semibold tabular-nums">₹{highestTeam?.remainingPurse ?? '—'} Cr</p>
                    </div>
                </div>
            </div>

            {error && (
                <div className="p-3 rounded-xl bg-red-100 border border-red-200 text-red-700 text-xs font-semibold flex items-center gap-2">
                    <AlertTriangle size={15} className="shrink-0" />
                    <span>{error}</span>
                </div>
            )}

            {isStageExpired && (
                <div className="p-2.5 rounded-xl bg-amber-100 border border-amber-300 text-amber-900 text-xs font-semibold flex items-center gap-2">
                    <Clock size={14} className="shrink-0" />
                    <span>Decision countdown ended — resolving automatically...</span>
                </div>
            )}

            {/* Stage 1: Former Team First Decision */}
            {phase === 'AWAITING_FORMER_DECISION_1' && (
                <div className="bg-white rounded-xl p-3.5 border border-amber-200 space-y-3">
                    {isFormerTeam ? (
                        <div className="flex flex-wrap gap-2.5">
                            <button
                                type="button"
                                disabled={submitting || isStageExpired}
                                onClick={() => handleDecision1('ACCEPT')}
                                className="flex-1 min-w-[140px] py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold text-sm flex items-center justify-center gap-2"
                            >
                                <CheckCircle2 size={16} /> {submitting ? 'Submitting...' : `Use RTM (₹${originalBid} Cr)`}
                            </button>
                            <button
                                type="button"
                                disabled={submitting || isStageExpired}
                                onClick={() => handleDecision1('DECLINE')}
                                className="flex-1 min-w-[140px] py-2.5 px-4 rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white font-bold text-sm flex items-center justify-center gap-2"
                            >
                                <XCircle size={16} /> Decline RTM
                            </button>
                        </div>
                    ) : (
                        <p className="text-xs font-semibold text-amber-800 flex items-center gap-1.5">
                            <Clock size={14} className="shrink-0" />
                            <span>Waiting for {formerCode} to decide whether to use RTM at ₹{originalBid} Cr...</span>
                        </p>
                    )}
                </div>
            )}

            {/* Stage 2: Highest Bidder Counter Opportunity */}
            {phase === 'AWAITING_HIGHEST_BIDDER_COUNTER' && (
                <div className="bg-white rounded-xl p-3.5 border border-amber-200 space-y-3">
                    {isHighestBidder ? (
                        <div className="flex flex-wrap items-center gap-2.5">
                            <input
                                type="number"
                                step="0.05"
                                min={minCounterBid}
                                disabled={submitting || isStageExpired}
                                value={counterInput}
                                onChange={(e) => setCounterInput(e.target.value)}
                                aria-label="Counter bid amount in Crores"
                                className="w-32 px-3 py-2 rounded-xl border border-gray-300 text-sm font-bold text-gray-900 tabular-nums"
                            />
                            <button
                                type="button"
                                disabled={submitting || isStageExpired}
                                onClick={() => handleCounter('INCREASE')}
                                className="flex-1 min-w-[140px] py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-bold text-sm flex items-center justify-center gap-2"
                            >
                                <Gavel size={16} /> {submitting ? 'Submitting...' : `Increase (Min ₹${minCounterBid} Cr)`}
                            </button>
                            <button
                                type="button"
                                disabled={submitting || isStageExpired}
                                onClick={() => handleCounter('DECLINE')}
                                className="py-2.5 px-4 rounded-xl bg-gray-200 hover:bg-gray-300 disabled:opacity-50 text-gray-800 font-bold text-sm"
                            >
                                Keep Price &amp; Yield
                            </button>
                        </div>
                    ) : (
                        <p className="text-xs font-semibold text-amber-800 flex items-center gap-1.5">
                            <Clock size={14} className="shrink-0" />
                            <span>{formerCode} exercised RTM! Waiting for {highestCode} to increase bid or decline...</span>
                        </p>
                    )}
                </div>
            )}

            {/* Stage 3: Former Team Final Decision */}
            {phase === 'AWAITING_FORMER_FINAL_DECISION' && (
                <div className="bg-white rounded-xl p-3.5 border border-amber-200 space-y-3">
                    {isFormerTeam ? (
                        <div className="flex flex-wrap gap-2.5">
                            <button
                                type="button"
                                disabled={submitting || isStageExpired}
                                onClick={() => handleFinalDecision('ACCEPT')}
                                className="flex-1 min-w-[150px] py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold text-sm flex items-center justify-center gap-2"
                            >
                                <CheckCircle2 size={16} /> Match ₹{rtmState.counterBidAmount} Cr
                            </button>
                            <button
                                type="button"
                                disabled={submitting || isStageExpired}
                                onClick={() => handleFinalDecision('REJECT')}
                                className="flex-1 min-w-[150px] py-2.5 px-4 rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white font-bold text-sm flex items-center justify-center gap-2"
                            >
                                <XCircle size={16} /> Decline ₹{rtmState.counterBidAmount} Cr
                            </button>
                        </div>
                    ) : (
                        <p className="text-xs font-semibold text-amber-800 flex items-center gap-1.5">
                            <Clock size={14} className="shrink-0" />
                            <span>Waiting for {formerCode}&apos;s final decision on ₹{rtmState.counterBidAmount} Cr...</span>
                        </p>
                    )}
                </div>
            )}
        </div>
    );
};

export default RtmAuctionPanel;
