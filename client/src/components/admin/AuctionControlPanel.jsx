import React, { useEffect, useState } from 'react';
import { Play, Pause, RotateCcw, SkipForward, Ban, CheckCircle, ListFilter, Lock, Square, Layers } from 'lucide-react';
import { toCr } from '../../utils/formatCurrency';

const AuctionControlPanel = ({
    auctionState,
    teams = [],
    unsoldCount = 0,
    isReadOnly = false,
    rtmPending = false,
    retentionBlockingStart = false,
    submittingAction = null,
    onStartAuction,
    onStartSet,
    onStopAuto,
    onChangeMode,
    onNextPlayer,
    onResume,
    onPause,
    onResetTimer,
    onRequestMarkUnsold,
    onRequestForceSell,
    onOpenUnsoldModal
}) => {
    const [sellTeamCode, setSellTeamCode] = useState('');
    const [sellAmountCr, setSellAmountCr] = useState('');
    const [formError, setFormError] = useState('');
    const [selectedSetNumber, setSelectedSetNumber] = useState('');

    const status = auctionState?.status || 'WAITING';
    const setState = auctionState?.setState || {};
    const setsSummary = auctionState?.setsSummary || [];
    const nextEligibleSet = auctionState?.nextEligibleSet || null;
    const automationMode = auctionState?.automationMode || 'MANUAL';
    const pendingModeSwitch = auctionState?.pendingModeSwitch || null;

    const hasCurrentPlayer = Boolean(auctionState?.currentPlayer);
    const isTransition = setState.status === 'TRANSITION';
    const isPausedTransition = setState.status === 'PAUSED_TRANSITION';
    const isActiveBidding = status === 'ACTIVE';
    const isPausedBidding = status === 'PAUSED' && !isPausedTransition;
    const isAutoRunning = Boolean(setState.active);
    const isRoundBusy = isActiveBidding || isPausedBidding || isTransition || isPausedTransition || rtmPending;

    const controlsDisabled = isReadOnly || rtmPending || Boolean(submittingAction);
    const canPause = !controlsDisabled && (isActiveBidding || isTransition);
    const canResume = !controlsDisabled && (isPausedBidding || isPausedTransition);
    const canResetBidTimer = !controlsDisabled && hasCurrentPlayer && !isTransition && !isPausedTransition;

    useEffect(() => {
        if (selectedSetNumber === '' && nextEligibleSet) {
            setSelectedSetNumber(String(nextEligibleSet.setNumber));
        } else if (selectedSetNumber !== '') {
            const match = setsSummary.find((s) => String(s.setNumber) === String(selectedSetNumber));
            if (match && match.availableCount === 0 && nextEligibleSet) {
                setSelectedSetNumber(String(nextEligibleSet.setNumber));
            }
        }
    }, [nextEligibleSet, setsSummary, selectedSetNumber]);

    const handleForceSellClick = (e) => {
        e.preventDefault();
        setFormError('');
        if (!hasCurrentPlayer) {
            return setFormError('Bring a player live before force selling.');
        }
        if (!sellTeamCode) {
            return setFormError('Select a winning franchise.');
        }
        const amountCr = Math.round(parseFloat(sellAmountCr) * 100) / 100;
        if (!Number.isFinite(amountCr) || amountCr <= 0) {
            return setFormError('Enter a valid price in Crores (e.g. 2.5).');
        }
        const selectedTeam = teams.find(
            (t) => String(t.code || t.id || '').toUpperCase() === sellTeamCode.toUpperCase()
        );
        if (selectedTeam && Number(selectedTeam.remainingPurse) < amountCr) {
            return setFormError(
                `${sellTeamCode} only has ₹${toCr(selectedTeam.remainingPurse)} Cr remaining.`
            );
        }
        onRequestForceSell(sellTeamCode, amountCr);
    };

    return (
        <div className="bg-admin-card border border-white/[0.08] rounded-2xl p-6 space-y-5">
            <div>
                <h3 className="text-sm font-bold text-white uppercase tracking-wider">Auction Control Deck</h3>
                <p className="text-xs text-slate-400 mt-0.5">
                    Automatic set progression, live round timing, and adjudication controls.
                </p>
            </div>

            {isReadOnly && (
                <div className="p-3 rounded-xl bg-red-500/15 border border-red-500/30 text-red-200 text-xs font-semibold flex items-center gap-2">
                    <Lock size={14} className="shrink-0" />
                    <span>Season is CLOSED / ARCHIVED. Auction controls are locked in read-only mode.</span>
                </div>
            )}

            {rtmPending && (
                <div className="p-3 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-200 text-xs font-semibold flex items-center gap-2">
                    <Lock size={14} className="shrink-0" />
                    <span>RTM decision is currently pending. Resolve the RTM workflow below before advancing rounds.</span>
                </div>
            )}

            {retentionBlockingStart && !isReadOnly && (
                <div className="p-3 rounded-xl bg-amber-500/15 border border-amber-500/30 text-amber-200 text-xs font-semibold">
                    Season 2+ retentions must be locked in Season Management before starting the auction.
                </div>
            )}

            {/* Mode Selection */}
            <div className="p-3.5 rounded-xl bg-admin-navy-light border border-white/[0.07] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                        Progression Mode
                    </span>
                    {pendingModeSwitch && (
                        <span className="text-[10px] font-semibold text-amber-300">
                            Switching to {pendingModeSwitch === 'AUTO_SET' ? 'Auto Set' : 'Manual'} after round
                        </span>
                    )}
                </div>
                <div className="grid grid-cols-2 gap-1.5 bg-admin-navy p-1 rounded-xl border border-white/[0.06]">
                    <button
                        type="button"
                        disabled={controlsDisabled}
                        onClick={() => onChangeMode?.('AUTO_SET')}
                        className={`py-2 rounded-lg text-xs font-bold transition-colors ${
                            automationMode === 'AUTO_SET'
                                ? 'bg-admin-green text-slate-950'
                                : 'text-slate-300 hover:bg-white/5'
                        }`}
                    >
                        Automatic Set
                    </button>
                    <button
                        type="button"
                        disabled={controlsDisabled}
                        onClick={() => onChangeMode?.('MANUAL')}
                        className={`py-2 rounded-lg text-xs font-bold transition-colors ${
                            automationMode === 'MANUAL'
                                ? 'bg-blue-600 text-white'
                                : 'text-slate-300 hover:bg-white/5'
                        }`}
                    >
                        Manual
                    </button>
                </div>
            </div>

            {/* Automatic Set Controls */}
            <div className="p-3.5 rounded-xl bg-admin-navy-light border border-white/[0.07] space-y-2.5">
                <label className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    <Layers size={12} className="text-admin-green" /> Set Selection &amp; Progression
                </label>

                <select
                    value={selectedSetNumber}
                    onChange={(e) => setSelectedSetNumber(e.target.value)}
                    disabled={controlsDisabled || isAutoRunning}
                    className="w-full bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-xs text-white disabled:opacity-50"
                >
                    {setsSummary.length === 0 && <option value="">No sets available</option>}
                    {setsSummary.map((s) => (
                        <option key={s.setNumber} value={String(s.setNumber)}>
                            Set {s.setNumber}: {s.setName} ({s.availableCount} avail / {s.totalPlayers} total)
                        </option>
                    ))}
                </select>

                <div className="grid grid-cols-1 gap-2">
                    <button
                        type="button"
                        disabled={
                            controlsDisabled ||
                            retentionBlockingStart ||
                            isRoundBusy ||
                            selectedSetNumber === '' ||
                            (setsSummary.find((s) => String(s.setNumber) === String(selectedSetNumber))?.availableCount || 0) === 0
                        }
                        onClick={() => onStartSet?.(Number(selectedSetNumber))}
                        className="w-full py-2.5 rounded-xl bg-admin-green hover:bg-emerald-600 disabled:opacity-40 text-slate-950 text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors"
                    >
                        <Play size={14} />
                        <span>{submittingAction === 'startSet' ? 'Starting Set...' : 'Start Selected Set'}</span>
                    </button>

                    <button
                        type="button"
                        disabled={controlsDisabled || retentionBlockingStart || isRoundBusy || !nextEligibleSet}
                        onClick={() => onStartSet?.(nextEligibleSet?.setNumber)}
                        className="w-full py-2.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 disabled:opacity-40 text-emerald-300 text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors"
                    >
                        <SkipForward size={14} />
                        <span>
                            {nextEligibleSet
                                ? `Start Next Set (Set ${nextEligibleSet.setNumber}: ${nextEligibleSet.setName})`
                                : 'All Sets Completed'}
                        </span>
                    </button>

                    {isAutoRunning && (
                        <button
                            type="button"
                            disabled={controlsDisabled}
                            onClick={onStopAuto}
                            className="w-full py-2.5 rounded-xl bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 disabled:opacity-40 text-red-300 text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors"
                        >
                            <Square size={13} />
                            <span>{submittingAction === 'stopAuto' ? 'Stopping...' : 'Stop Auto Progression'}</span>
                        </button>
                    )}
                </div>
            </div>

            {/* Primary Flow Controls */}
            <div className="space-y-2.5">
                {automationMode === 'MANUAL' && (!hasCurrentPlayer || status === 'WAITING') && !isTransition && (
                    <button
                        type="button"
                        disabled={controlsDisabled || retentionBlockingStart}
                        onClick={onStartAuction}
                        className="w-full py-2.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 disabled:opacity-40 text-white text-xs font-bold inline-flex items-center justify-center gap-2 transition-colors"
                    >
                        <Play size={14} />
                        <span>{submittingAction === 'start' ? 'Starting Auction...' : 'Start Single Round (Manual)'}</span>
                    </button>
                )}

                {automationMode === 'MANUAL' && (
                    <button
                        type="button"
                        disabled={controlsDisabled || retentionBlockingStart}
                        onClick={onNextPlayer}
                        className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-bold inline-flex items-center justify-center gap-2 transition-colors"
                    >
                        <SkipForward size={14} />
                        <span>{submittingAction === 'next' ? 'Loading Next Player...' : 'End Current & Next Player'}</span>
                    </button>
                )}

                <div className="grid grid-cols-3 gap-2">
                    <button
                        type="button"
                        disabled={!canResume}
                        onClick={onResume}
                        className="py-2.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-xs font-semibold disabled:opacity-40 inline-flex items-center justify-center gap-1"
                    >
                        <Play size={13} /> Resume
                    </button>
                    <button
                        type="button"
                        disabled={!canPause}
                        onClick={onPause}
                        className="py-2.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/30 text-amber-300 text-xs font-semibold disabled:opacity-40 inline-flex items-center justify-center gap-1"
                    >
                        <Pause size={13} /> Pause
                    </button>
                    <button
                        type="button"
                        disabled={!canResetBidTimer}
                        onClick={onResetTimer}
                        className="py-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 text-xs font-semibold disabled:opacity-40 inline-flex items-center justify-center gap-1"
                    >
                        <RotateCcw size={13} /> Reset
                    </button>
                </div>
            </div>

            {/* Adjudication Controls */}
            <div className="pt-4 border-t border-white/[0.08] space-y-3">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Manual Override
                </p>

                <button
                    type="button"
                    disabled={controlsDisabled || !hasCurrentPlayer || isTransition || isPausedTransition}
                    onClick={onRequestMarkUnsold}
                    className="w-full py-2.5 rounded-xl bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-red-300 text-xs font-semibold disabled:opacity-40 inline-flex items-center justify-center gap-1.5"
                >
                    <Ban size={14} /> Mark Player UNSOLD (End Turn)
                </button>

                <form onSubmit={handleForceSellClick} className="p-3.5 rounded-xl bg-admin-navy-light border border-white/[0.08] space-y-2.5">
                    <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                        Force Sell To Franchise (Crores)
                    </label>
                    <select
                        value={sellTeamCode}
                        onChange={(e) => setSellTeamCode(e.target.value)}
                        disabled={controlsDisabled || !hasCurrentPlayer || isTransition || isPausedTransition}
                        className="w-full bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-xs text-white disabled:opacity-50"
                    >
                        <option value="">Select Team...</option>
                        {teams.map((t) => {
                            const code = String(t.code || t.id || '').toUpperCase();
                            return (
                                <option key={code} value={code}>
                                    {t.name} ({code}) — ₹{toCr(t.remainingPurse)} Cr
                                </option>
                            );
                        })}
                    </select>
                    <input
                        type="number"
                        step="0.05"
                        min="0.05"
                        placeholder="Sale Price (₹ Cr, e.g. 4.50)"
                        value={sellAmountCr}
                        onChange={(e) => setSellAmountCr(e.target.value)}
                        disabled={controlsDisabled || !hasCurrentPlayer || isTransition || isPausedTransition}
                        className="w-full bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-xs text-white tabular-nums disabled:opacity-50"
                    />
                    {formError && <p className="text-[11px] text-red-300 font-medium">{formError}</p>}
                    <button
                        type="submit"
                        disabled={controlsDisabled || !hasCurrentPlayer || isTransition || isPausedTransition}
                        className="w-full py-2.5 rounded-xl bg-purple-600 hover:bg-purple-500 disabled:opacity-40 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5"
                    >
                        <CheckCircle size={14} /> Confirm Force Sale
                    </button>
                </form>
            </div>

            {/* Unsold Queue Trigger */}
            <div className="pt-3 border-t border-white/[0.08]">
                <button
                    type="button"
                    onClick={onOpenUnsoldModal}
                    className="w-full py-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-dashed border-white/15 text-slate-200 text-xs font-semibold inline-flex items-center justify-center gap-2"
                >
                    <ListFilter size={14} />
                    <span>Unsold Players Queue ({unsoldCount})</span>
                </button>
            </div>
        </div>
    );
};

export default AuctionControlPanel;

