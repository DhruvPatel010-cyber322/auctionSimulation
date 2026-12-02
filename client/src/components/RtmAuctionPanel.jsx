import React, { useState, useEffect } from 'react';
import { Shield, Gavel, CheckCircle2, XCircle, AlertTriangle, Clock } from 'lucide-react';
import {
    submitRtmFormerDecision1,
    submitRtmCounter,
    submitRtmFormerFinalDecision
} from '../services/api';

function getMinIncrement(currentBid) {
    if (currentBid >= 5) return 0.25;
    if (currentBid >= 2) return 0.20;
    if (currentBid >= 1) return 0.10;
    return 0.05;
}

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

    const phase = rtmState?.phase || 'NONE';
    const isActive = Boolean(rtmState?.active);
    const showCompleted = phase === 'COMPLETED' && rtmState?.winnerTeamCode;

    const originalBid = Number(rtmState?.originalBid || 0);
    const minIncrease = getMinIncrement(originalBid);
    const minCounterBid = Math.round((originalBid + minIncrease) * 100) / 100;

    useEffect(() => {
        if (phase === 'AWAITING_HIGHEST_BIDDER_COUNTER') {
            setCounterInput(String(minCounterBid));
            setError('');
        }
    }, [phase, minCounterBid]);

    if (!isActive && !showCompleted) return null;

    const normalizedMyCode = myTeamCode ? String(myTeamCode).toUpperCase() : null;
    const formerCode = rtmState?.formerTeamCode;
    const highestCode = rtmState?.highestBidderCode;

    const formerTeam = teams.find(t => (t.code || t.id)?.toUpperCase() === formerCode);
    const highestTeam = teams.find(t => (t.code || t.id)?.toUpperCase() === highestCode);
    const player = rtmState?.player || currentPlayer;

    const isFormerTeam = normalizedMyCode && normalizedMyCode === formerCode;
    const isHighestBidder = normalizedMyCode && normalizedMyCode === highestCode;

    const handleDecision1 = async (decision) => {
        if (submitting) return;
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
        if (submitting) return;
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
        if (submitting) return;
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
        <div className="bg-amber-50 border-2 border-amber-300 rounded-3xl p-5 shadow-md space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                    {player?.image && (
                        <img src={player.image} alt={player.name} className="w-12 h-12 rounded-full object-cover border border-amber-300 bg-white" />
                    )}
                    <div>
                        <span className="text-[10px] font-black uppercase tracking-widest text-amber-700 flex items-center gap-1">
                            <Shield size={12} /> Right To Match (RTM)
                        </span>
                        <h3 className="text-lg font-black text-gray-900">{player?.name || 'Player'}</h3>
                    </div>
                </div>
                <div className="text-right text-xs">
                    <p className="text-gray-500">Original Highest Bid</p>
                    <p className="text-lg font-black text-gray-900">₹{originalBid} Cr ({highestCode})</p>
                </div>
            </div>

            {error && (
                <div className="p-3 rounded-xl bg-red-100 border border-red-200 text-red-700 text-xs font-semibold flex items-center gap-2">
                    <AlertTriangle size={15} className="shrink-0" />
                    <span>{error}</span>
                </div>
            )}

            {/* State 1: Former Team First Decision */}
            {phase === 'AWAITING_FORMER_DECISION_1' && (
                <div className="bg-white rounded-2xl p-4 border border-amber-200 space-y-3">
                    <div className="flex flex-wrap justify-between gap-2 text-xs text-gray-600">
                        <span>Former Team: <strong className="text-gray-900">{formerCode}</strong></span>
                        <span>Available RTM Cards: <strong className="text-amber-700">{formerTeam?.remainingRtmCards ?? '—'}</strong></span>
                        <span>Former Team Purse: <strong className="text-emerald-700">₹{formerTeam?.remainingPurse ?? '—'} Cr</strong></span>
                    </div>

                    {isFormerTeam ? (
                        <div className="flex flex-wrap gap-3 pt-1">
                            <button
                                type="button"
                                disabled={submitting}
                                onClick={() => handleDecision1('ACCEPT')}
                                className="flex-1 min-w-[140px] py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold text-sm flex items-center justify-center gap-2"
                            >
                                <CheckCircle2 size={16} /> {submitting ? 'Submitting...' : 'Accept RTM'}
                            </button>
                            <button
                                type="button"
                                disabled={submitting}
                                onClick={() => handleDecision1('DECLINE')}
                                className="flex-1 min-w-[140px] py-2.5 px-4 rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white font-bold text-sm flex items-center justify-center gap-2"
                            >
                                <XCircle size={16} /> Decline RTM
                            </button>
                        </div>
                    ) : (
                        <p className="text-xs font-semibold text-amber-800 flex items-center gap-1.5">
                            <Clock size={14} /> Waiting for {formerCode} to decide whether to exercise RTM at ₹{originalBid} Cr...
                        </p>
                    )}
                </div>
            )}

            {/* State 2: Highest Bidder Counter Opportunity */}
            {phase === 'AWAITING_HIGHEST_BIDDER_COUNTER' && (
                <div className="bg-white rounded-2xl p-4 border border-amber-200 space-y-3">
                    <div className="flex flex-wrap justify-between gap-2 text-xs text-gray-600">
                        <span>Highest Bidder: <strong className="text-gray-900">{highestCode}</strong></span>
                        <span>Min Counter Bid: <strong className="text-blue-700">₹{minCounterBid} Cr</strong></span>
                        <span>Available Purse: <strong className="text-emerald-700">₹{highestTeam?.remainingPurse ?? '—'} Cr</strong></span>
                    </div>

                    {isHighestBidder ? (
                        <div className="flex flex-wrap items-center gap-3 pt-1">
                            <input
                                type="number"
                                step="0.05"
                                min={minCounterBid}
                                disabled={submitting}
                                value={counterInput}
                                onChange={(e) => setCounterInput(e.target.value)}
                                className="w-36 px-3 py-2 rounded-xl border border-gray-300 text-sm font-bold text-gray-900"
                            />
                            <button
                                type="button"
                                disabled={submitting}
                                onClick={() => handleCounter('INCREASE')}
                                className="flex-1 min-w-[140px] py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white font-bold text-sm flex items-center justify-center gap-2"
                            >
                                <Gavel size={16} /> {submitting ? 'Submitting...' : 'Increase Bid'}
                            </button>
                            <button
                                type="button"
                                disabled={submitting}
                                onClick={() => handleCounter('DECLINE')}
                                className="py-2.5 px-4 rounded-xl bg-gray-200 hover:bg-gray-300 disabled:opacity-50 text-gray-800 font-bold text-sm"
                            >
                                Decline Increase
                            </button>
                        </div>
                    ) : (
                        <p className="text-xs font-semibold text-amber-800 flex items-center gap-1.5">
                            <Clock size={14} /> {formerCode} accepted RTM! Waiting for {highestCode} to submit one counter bid or decline...
                        </p>
                    )}
                </div>
            )}

            {/* State 3: Former Team Final Decision */}
            {phase === 'AWAITING_FORMER_FINAL_DECISION' && (
                <div className="bg-white rounded-2xl p-4 border border-amber-200 space-y-3">
                    <div className="flex flex-wrap justify-between gap-2 text-xs text-gray-600">
                        <span>Original Bid: <strong>₹{originalBid} Cr</strong></span>
                        <span>Increased Counter Bid: <strong className="text-blue-700">₹{rtmState.counterBidAmount} Cr</strong></span>
                        <span>Former Team Purse: <strong className="text-emerald-700">₹{formerTeam?.remainingPurse ?? '—'} Cr</strong></span>
                    </div>

                    {isFormerTeam ? (
                        <div className="flex flex-wrap gap-3 pt-1">
                            <button
                                type="button"
                                disabled={submitting}
                                onClick={() => handleFinalDecision('ACCEPT')}
                                className="flex-1 min-w-[150px] py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold text-sm flex items-center justify-center gap-2"
                            >
                                <CheckCircle2 size={16} /> Accept ₹{rtmState.counterBidAmount} Cr
                            </button>
                            <button
                                type="button"
                                disabled={submitting}
                                onClick={() => handleFinalDecision('REJECT')}
                                className="flex-1 min-w-[150px] py-2.5 px-4 rounded-xl bg-red-600 hover:bg-red-500 disabled:opacity-50 text-white font-bold text-sm flex items-center justify-center gap-2"
                            >
                                <XCircle size={16} /> Reject ₹{rtmState.counterBidAmount} Cr
                            </button>
                        </div>
                    ) : (
                        <p className="text-xs font-semibold text-amber-800 flex items-center gap-1.5">
                            <Clock size={14} /> Waiting for {formerCode}&apos;s final decision on ₹{rtmState.counterBidAmount} Cr...
                        </p>
                    )}
                </div>
            )}

            {/* State 4: Completed */}
            {phase === 'COMPLETED' && (
                <div className="bg-emerald-50 rounded-2xl p-4 border border-emerald-200 flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <p className="text-xs font-black uppercase text-emerald-700">RTM Completed</p>
                        <p className="text-sm font-bold text-gray-900">
                            {player?.name || 'Player'} sold to <strong>{rtmState.winnerTeamCode}</strong> for <strong>₹{rtmState.finalPrice} Cr</strong>
                        </p>
                    </div>
                    <span className="text-xs font-bold px-3 py-1 rounded-full bg-white border border-emerald-200 text-emerald-800">
                        {rtmState.rtmCardConsumed ? 'RTM Card Used' : 'No RTM Card Used'}
                    </span>
                </div>
            )}
        </div>
    );
};

export default RtmAuctionPanel;
