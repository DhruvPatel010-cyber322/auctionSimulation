import React, { useMemo, useState } from 'react';
import {
    Play,
    Pause,
    RotateCcw,
    SkipForward,
    Ban,
    CheckCircle,
    ListFilter,
    Lock,
    Square,
    ChevronDown,
    SlidersHorizontal
} from 'lucide-react';
import { toCr } from '../../utils/formatCurrency';
import { cn } from '../../lib/utils';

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
    onRequestConfigureStartSet,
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
    const [manualSelectedSet, setManualSelectedSet] = useState('');
    const [overrideOpen, setOverrideOpen] = useState(false);

    const status = auctionState?.status || 'WAITING';
    const setState = auctionState?.setState || {};
    const setsSummary = useMemo(() => auctionState?.setsSummary || [], [auctionState?.setsSummary]);
    const nextEligibleSet = auctionState?.nextEligibleSet || null;
    const automationMode = auctionState?.automationMode || 'MANUAL';
    const pendingModeSwitch = auctionState?.pendingModeSwitch || null;

    const selectedSetNumber = useMemo(() => {
        if (manualSelectedSet !== '') {
            const match = setsSummary.find((s) => String(s.setNumber) === String(manualSelectedSet));
            if (match && (match.availableCount > 0 || !nextEligibleSet)) {
                return String(manualSelectedSet);
            }
        }
        return nextEligibleSet ? String(nextEligibleSet.setNumber) : '';
    }, [manualSelectedSet, setsSummary, nextEligibleSet]);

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

    const selectedSetObj = setsSummary.find((s) => String(s.setNumber) === String(selectedSetNumber));
    const canStartSelectedSet =
        !controlsDisabled &&
        !retentionBlockingStart &&
        !isRoundBusy &&
        selectedSetNumber !== '' &&
        (selectedSetObj?.availableCount || 0) > 0;

    return (
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-4 space-y-3.5">
            <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#111827]">Auction Controls</h3>
                {pendingModeSwitch && (
                    <span className="text-[11px] font-medium text-[#D97706]">
                        Switching to {pendingModeSwitch === 'AUTO_SET' ? 'Auto Set' : 'Manual'}
                    </span>
                )}
            </div>

            {isReadOnly && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-[#DC2626] text-xs font-medium flex items-center gap-2">
                    <Lock size={14} className="shrink-0" />
                    <span>Historical read-only season. Auction controls locked.</span>
                </div>
            )}

            {rtmPending && (
                <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs font-medium flex items-center gap-2">
                    <Lock size={14} className="shrink-0" />
                    <span>Resolve pending RTM decision before continuing.</span>
                </div>
            )}

            {retentionBlockingStart && !isReadOnly && (
                <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs font-medium">
                    Lock Season 2+ retentions before starting the auction.
                </div>
            )}

            {/* Mode Switch */}
            <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
                <button
                    type="button"
                    disabled={controlsDisabled}
                    onClick={() => onChangeMode?.('AUTO_SET')}
                    className={cn(
                        'py-1.5 rounded-md text-xs font-medium transition-colors',
                        automationMode === 'AUTO_SET'
                            ? 'bg-[#059669] text-white'
                            : 'text-[#64748B] hover:text-[#111827]'
                    )}
                >
                    Auto Set
                </button>
                <button
                    type="button"
                    disabled={controlsDisabled}
                    onClick={() => onChangeMode?.('MANUAL')}
                    className={cn(
                        'py-1.5 rounded-md text-xs font-medium transition-colors',
                        automationMode === 'MANUAL'
                            ? 'bg-[#111827] text-white'
                            : 'text-[#64748B] hover:text-[#111827]'
                    )}
                >
                    Manual
                </button>
            </div>

            {/* Contextual Set / Round Start Controls */}
            {!isRoundBusy && (
                <div className="space-y-3">
                    {setsSummary.length > 0 && (
                        <div>
                            <label className="block text-xs font-medium text-[#64748B] mb-1">
                                Auction Set
                            </label>
                            <select
                                value={selectedSetNumber}
                                onChange={(e) => setManualSelectedSet(e.target.value)}
                                disabled={controlsDisabled || isAutoRunning}
                                className="w-full bg-white border border-[#E2E8F0] rounded-lg px-3 py-2 text-xs text-[#111827] disabled:bg-slate-50"
                            >
                                {setsSummary.map((s) => (
                                    <option key={s.setNumber} value={String(s.setNumber)}>
                                        Set {s.setNumber}: {s.setName} ({s.availableCount}/{s.totalPlayers} avail)
                                    </option>
                                ))}
                            </select>
                        </div>
                    )}

                    {automationMode === 'AUTO_SET' ? (
                        <div className="space-y-2.5">
                            <div className="px-3 py-2 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-[11px] text-[#475569] flex items-center justify-between gap-2">
                                <span className="inline-flex items-center gap-1 font-medium text-[#111827]">
                                    <SlidersHorizontal size={12} className="text-[#059669]" />
                                    Saved Set Timers
                                </span>
                                <span className="tabular-nums">
                                    {auctionState?.lastSetTimingConfig?.bidDurationSeconds ?? auctionState?.bidDuration ?? 15}s ·{' '}
                                    {auctionState?.lastSetTimingConfig?.transitionDurationSeconds ?? auctionState?.transitionDurationSeconds ?? 3}s ·{' '}
                                    {auctionState?.lastSetTimingConfig?.rtmDurationSeconds ?? auctionState?.rtmDurationSeconds ?? 30}s
                                </span>
                            </div>
                            <button
                                type="button"
                                disabled={!canStartSelectedSet}
                                onClick={() => {
                                    if (onRequestConfigureStartSet) {
                                        onRequestConfigureStartSet(selectedSetObj || { setNumber: Number(selectedSetNumber) });
                                    } else {
                                        onStartSet?.(Number(selectedSetNumber));
                                    }
                                }}
                                className="w-full py-2.5 rounded-lg bg-[#059669] hover:bg-[#047857] disabled:opacity-40 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5"
                            >
                                <Play size={14} />
                                <span>
                                    {submittingAction === 'startSet'
                                        ? 'Starting Set...'
                                        : selectedSetObj
                                        ? `Configure & Start Set ${selectedSetObj.setNumber}`
                                        : 'Configure & Start Set'}
                                </span>
                            </button>

                            {nextEligibleSet && String(nextEligibleSet.setNumber) !== String(selectedSetNumber) && (
                                <button
                                    type="button"
                                    disabled={controlsDisabled || retentionBlockingStart}
                                    onClick={() => {
                                        if (onRequestConfigureStartSet) {
                                            onRequestConfigureStartSet(nextEligibleSet);
                                        } else {
                                            onStartSet?.(nextEligibleSet.setNumber);
                                        }
                                    }}
                                    className="w-full py-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#059669] text-xs font-medium inline-flex items-center justify-center gap-1.5"
                                >
                                    <SkipForward size={13} />
                                    <span>Start Next Eligible (Set {nextEligibleSet.setNumber})</span>
                                </button>
                            )}
                        </div>
                    ) : (
                        <div className="space-y-2">
                            {(!hasCurrentPlayer || status === 'WAITING') && (
                                <button
                                    type="button"
                                    disabled={controlsDisabled || retentionBlockingStart}
                                    onClick={onStartAuction}
                                    className="w-full py-2.5 rounded-lg bg-[#059669] hover:bg-[#047857] disabled:opacity-40 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5"
                                >
                                    <Play size={14} />
                                    <span>{submittingAction === 'start' ? 'Starting...' : 'Start Round'}</span>
                                </button>
                            )}
                            <button
                                type="button"
                                disabled={controlsDisabled || retentionBlockingStart}
                                onClick={onNextPlayer}
                                className="w-full py-2.5 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#111827] text-sm font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-40"
                            >
                                <SkipForward size={14} />
                                <span>{submittingAction === 'next' ? 'Loading...' : 'Next Player'}</span>
                            </button>
                        </div>
                    )}
                </div>
            )}

            {/* Urgent Live Round Controls (Always Immediate During Active/Paused Round) */}
            {isRoundBusy && (
                <div className="space-y-2.5">
                    <div className="grid grid-cols-3 gap-2">
                        <button
                            type="button"
                            disabled={!canPause}
                            onClick={onPause}
                            className="py-2 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-200 text-amber-800 text-xs font-medium disabled:opacity-40 inline-flex items-center justify-center gap-1"
                        >
                            <Pause size={13} /> Pause
                        </button>
                        <button
                            type="button"
                            disabled={!canResume}
                            onClick={onResume}
                            className="py-2 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-[#059669] text-xs font-medium disabled:opacity-40 inline-flex items-center justify-center gap-1"
                        >
                            <Play size={13} /> Resume
                        </button>
                        <button
                            type="button"
                            disabled={!canResetBidTimer}
                            onClick={onResetTimer}
                            className="py-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#111827] text-xs font-medium disabled:opacity-40 inline-flex items-center justify-center gap-1"
                        >
                            <RotateCcw size={13} /> Reset
                        </button>
                    </div>

                    {automationMode === 'MANUAL' && (
                        <button
                            type="button"
                            disabled={controlsDisabled || retentionBlockingStart}
                            onClick={onNextPlayer}
                            className="w-full py-2 rounded-lg bg-[#059669] hover:bg-[#047857] disabled:opacity-40 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5"
                        >
                            <SkipForward size={13} />
                            <span>{submittingAction === 'next' ? 'Advancing...' : 'Next Player'}</span>
                        </button>
                    )}

                    {isAutoRunning && (
                        <button
                            type="button"
                            disabled={controlsDisabled}
                            onClick={onStopAuto}
                            className="w-full py-2 rounded-lg bg-red-50 hover:bg-red-100 border border-red-200 text-[#DC2626] text-xs font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-40"
                        >
                            <Square size={12} />
                            <span>{submittingAction === 'stopAuto' ? 'Stopping...' : 'Stop Auto Progression'}</span>
                        </button>
                    )}

                    {hasCurrentPlayer && !isTransition && !isPausedTransition && (
                        <button
                            type="button"
                            disabled={controlsDisabled}
                            onClick={onRequestMarkUnsold}
                            className="w-full py-2 rounded-lg bg-white hover:bg-red-50 border border-[#E2E8F0] hover:border-red-200 text-[#DC2626] text-xs font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-40"
                        >
                            <Ban size={13} /> Mark UNSOLD (End Round)
                        </button>
                    )}
                </div>
            )}

            {/* Collapsible Force Sell Override */}
            <div className="pt-3 border-t border-[#E2E8F0] space-y-2.5">
                <button
                    type="button"
                    onClick={() => setOverrideOpen((v) => !v)}
                    className="w-full flex items-center justify-between text-xs font-medium text-[#64748B] hover:text-[#111827]"
                >
                    <span>Manual Force Sale Override</span>
                    <ChevronDown
                        size={14}
                        className={cn('transition-transform', overrideOpen && 'rotate-180')}
                    />
                </button>

                {overrideOpen && (
                    <form onSubmit={handleForceSellClick} className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] space-y-2.5">
                        <select
                            value={sellTeamCode}
                            onChange={(e) => setSellTeamCode(e.target.value)}
                            disabled={controlsDisabled || !hasCurrentPlayer || isTransition || isPausedTransition}
                            className="w-full bg-white border border-[#E2E8F0] rounded-lg px-2.5 py-2 text-xs text-[#111827] disabled:bg-slate-100"
                        >
                            <option value="">Select Franchise...</option>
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
                            placeholder="Price (₹ Cr)"
                            value={sellAmountCr}
                            onChange={(e) => setSellAmountCr(e.target.value)}
                            disabled={controlsDisabled || !hasCurrentPlayer || isTransition || isPausedTransition}
                            className="w-full bg-white border border-[#E2E8F0] rounded-lg px-2.5 py-2 text-xs text-[#111827] tabular-nums disabled:bg-slate-100"
                        />
                        {formError && <p className="text-[11px] text-[#DC2626] font-medium">{formError}</p>}
                        <button
                            type="submit"
                            disabled={controlsDisabled || !hasCurrentPlayer || isTransition || isPausedTransition}
                            className="w-full py-2 rounded-lg bg-[#111827] hover:bg-slate-800 disabled:opacity-40 text-white text-xs font-medium inline-flex items-center justify-center gap-1.5"
                        >
                            <CheckCircle size={13} /> Confirm Force Sale
                        </button>
                    </form>
                )}

                <button
                    type="button"
                    onClick={onOpenUnsoldModal}
                    className="w-full py-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#111827] text-xs font-medium inline-flex items-center justify-center gap-1.5"
                >
                    <ListFilter size={13} className="text-[#64748B]" />
                    <span>Unsold Queue ({unsoldCount})</span>
                </button>
            </div>
        </div>
    );
};

export default AuctionControlPanel;
