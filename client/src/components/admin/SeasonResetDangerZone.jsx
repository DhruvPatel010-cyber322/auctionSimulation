import React, { useCallback, useEffect, useState } from 'react';
import {
    AlertTriangle,
    CheckCircle2,
    Lock,
    RefreshCw,
    RotateCcw,
    ShieldAlert,
    ShieldCheck,
    X
} from 'lucide-react';
import {
    getAdminSeasonResetPreview,
    resetAdminSeason,
    setAdminSeasonTestMode
} from '../../services/api';
import { cn } from '../../lib/utils';

const SeasonResetDangerZone = ({ seasonId, season, onResetComplete, onSeasonUpdated }) => {
    const [expanded, setExpanded] = useState(false);
    const [preview, setPreview] = useState(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [successMsg, setSuccessMsg] = useState('');

    // Test-mode designation dialog
    const [showDesignateModal, setShowDesignateModal] = useState(false);
    const [designateConfirmName, setDesignateConfirmName] = useState('');
    const [designateReason, setDesignateReason] = useState('');
    const [designating, setDesignating] = useState(false);

    // Reset dialog
    const [showResetModal, setShowResetModal] = useState(false);
    const [resetConfirmName, setResetConfirmName] = useState('');
    const [resetExplicitChecked, setResetExplicitChecked] = useState(false);
    const [resetReason, setResetReason] = useState('');
    const [resetting, setResetting] = useState(false);

    const loadPreview = useCallback(async () => {
        if (!seasonId) return;
        setLoading(true);
        setError('');
        try {
            const res = await getAdminSeasonResetPreview(seasonId);
            setPreview(res);
        } catch (err) {
            setError(err?.response?.data?.message || err?.message || 'Failed to load reset safety preview.');
        } finally {
            setLoading(false);
        }
    }, [seasonId]);

    useEffect(() => {
        loadPreview();
    }, [loadPreview, season?.status, season?.seasonPhase, season?.isTestSeason, season?.resetGeneration]);

    const expectedName =
        preview?.exactConfirmationRequired ||
        season?.seasonName ||
        `Season ${season?.seasonNumber ?? season?.season ?? 1}`;

    const isTestSeason = Boolean(preview?.season?.isTestSeason ?? season?.isTestSeason);
    const permanentlyBlocked = Boolean(preview?.permanentlyBlocked);
    const eligibleToDesignate = Boolean(preview?.eligibleToDesignateTest);
    const eligibleToReset = Boolean(preview?.eligibleToReset);

    const handleToggleTestMode = async (enable) => {
        setError('');
        setSuccessMsg('');
        setDesignating(true);
        try {
            const res = await setAdminSeasonTestMode(seasonId, {
                enabled: enable,
                confirmSeasonName: enable ? designateConfirmName.trim() : expectedName,
                reason: designateReason.trim()
            });
            setSuccessMsg(res?.message || (enable ? 'Marked as TEST season.' : 'TEST designation removed.'));
            setShowDesignateModal(false);
            setDesignateConfirmName('');
            setDesignateReason('');
            await loadPreview();
            if (onSeasonUpdated) await onSeasonUpdated();
        } catch (err) {
            setError(err?.response?.data?.message || err?.message || 'Failed to update test-season designation.');
        } finally {
            setDesignating(false);
        }
    };

    const handleExecuteReset = async (e) => {
        e.preventDefault();
        if (resetting || !eligibleToReset) return;
        setError('');
        setSuccessMsg('');
        setResetting(true);
        try {
            const res = await resetAdminSeason(seasonId, {
                confirmSeasonName: resetConfirmName.trim(),
                explicitConfirm: resetExplicitChecked,
                reason: resetReason.trim()
            });
            setSuccessMsg(res?.message || `Season reset complete (Generation #${res?.resetGeneration}).`);
            setShowResetModal(false);
            setResetConfirmName('');
            setResetExplicitChecked(false);
            setResetReason('');
            await loadPreview();
            if (onResetComplete) await onResetComplete(res);
        } catch (err) {
            setError(err?.response?.data?.message || err?.message || 'Season reset failed.');
        } finally {
            setResetting(false);
        }
    };

    const affected = preview?.affectedCounts;
    const preserved = preview?.preservedSummary;

    return (
        <div className="bg-white border border-red-200 rounded-lg overflow-hidden">
            <button
                type="button"
                onClick={() => setExpanded((prev) => !prev)}
                aria-expanded={expanded}
                className="w-full px-4 sm:px-6 py-4 bg-red-50/70 hover:bg-red-50 border-b border-red-200/80 flex flex-wrap items-center justify-between gap-3 text-left transition-colors"
            >
                <div className="flex items-start gap-2.5 min-w-0">
                    <ShieldAlert size={18} className="text-[#DC2626] shrink-0 mt-0.5" />
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-sm sm:text-base font-semibold text-[#991B1B]">
                                Danger Zone — Reset Season
                            </h3>
                            {isTestSeason ? (
                                <span className="px-2 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-amber-900 text-[10px] font-bold uppercase tracking-wider">
                                    TEST Season
                                </span>
                            ) : (
                                <span className="px-2 py-0.5 rounded-full bg-slate-100 border border-slate-300 text-slate-700 text-[10px] font-bold uppercase tracking-wider">
                                    Protected
                                </span>
                            )}
                            {Number(preview?.season?.resetCount || 0) > 0 && (
                                <span className="px-2 py-0.5 rounded-full bg-white border border-red-200 text-red-700 text-[10px] font-semibold tabular-nums">
                                    Resets: {preview.season.resetCount} (Gen #{preview.season.resetGeneration})
                                </span>
                            )}
                        </div>
                        <p className="text-xs text-[#7F1D1D]/85 mt-0.5">
                            {expanded
                                ? 'Repeatedly reset an explicitly designated TEST season to its initial playable setup without deleting its identity, teams, owners, config, or player pool.'
                                : 'Collapsed by default. Click to inspect TEST-season reset eligibility and replacement counts.'}
                        </p>
                    </div>
                </div>
                <span className="text-xs font-semibold text-[#991B1B] shrink-0">
                    {expanded ? 'Hide' : 'Show'}
                </span>
            </button>

            {expanded && (
            <>
            <div className="px-4 sm:px-6 py-2.5 bg-red-50/40 border-b border-red-100 flex justify-end">
                <button
                    type="button"
                    onClick={loadPreview}
                    disabled={loading}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-red-50 border border-red-200 text-xs font-medium text-[#991B1B] shrink-0"
                >
                    <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
                    <span>Refresh Preview</span>
                </button>
            </div>

            <div className="p-4 sm:p-6 space-y-4">
                {error && (
                    <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-[#DC2626] text-xs font-medium flex items-start gap-2">
                        <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                        <span>{error}</span>
                    </div>
                )}

                {successMsg && (
                    <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-medium flex items-start gap-2">
                        <CheckCircle2 size={14} className="shrink-0 mt-0.5" />
                        <span>{successMsg}</span>
                    </div>
                )}

                {loading && !preview ? (
                    <p className="text-xs text-[#64748B] py-2">Loading read-only reset eligibility preview...</p>
                ) : (
                    <>
                        {/* Hard Protection / Blockers Banner */}
                        {preview?.blockers?.length > 0 && (
                            <div
                                className={cn(
                                    'p-3.5 rounded-lg border text-xs space-y-1.5',
                                    permanentlyBlocked
                                        ? 'bg-slate-50 border-slate-300 text-slate-800'
                                        : 'bg-amber-50 border-amber-200 text-amber-900'
                                )}
                            >
                                <p className="font-semibold flex items-center gap-1.5">
                                    <Lock size={13} className="shrink-0" />
                                    {permanentlyBlocked ? 'Permanently Protected Season' : 'Reset Requirements'}
                                </p>
                                <ul className="list-disc pl-4 space-y-0.5">
                                    {preview.blockers.map((b, i) => (
                                        <li key={i}>{b}</li>
                                    ))}
                                </ul>
                            </div>
                        )}

                        {/* Read-Only Preview Grid */}
                        {affected && preserved && (
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                                <div className="p-3.5 rounded-lg bg-red-50/40 border border-red-200/80 space-y-2">
                                    <p className="font-semibold text-[#991B1B] uppercase tracking-wider text-[11px]">
                                        Will Be Reset (Gameplay Only)
                                    </p>
                                    <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[#111827] tabular-nums">
                                        <span>Sold / Unsold / Live:</span>
                                        <span className="font-semibold text-right">
                                            {affected.soldPlayers} / {affected.unsoldPlayers} / {affected.livePlayers}
                                        </span>
                                        <span>Retained Players:</span>
                                        <span className="font-semibold text-right">{affected.retainedPlayers}</span>
                                        <span>Traded Players:</span>
                                        <span className="font-semibold text-right">{affected.tradedPlayers}</span>
                                        <span>Teams With Purchases:</span>
                                        <span className="font-semibold text-right">{affected.teamsWithPurchases}</span>
                                        <span>Teams Retention Submitted:</span>
                                        <span className="font-semibold text-right">{affected.teamsWithRetentionSubmitted}</span>
                                        <span>Teams With RTM Used:</span>
                                        <span className="font-semibold text-right">{affected.teamsWithRtmUsed}</span>
                                        <span>Trade Proposals Deleted:</span>
                                        <span className="font-semibold text-right">{affected.tradeProposals}</span>
                                        <span>Replacements (Pending):</span>
                                        <span className="font-semibold text-right">
                                            {affected.replacementsCount ?? 0} ({affected.pendingReplacementsCount ?? 0})
                                        </span>
                                        <span>Active Auction Bids:</span>
                                        <span className="font-semibold text-right">{affected.auctionBidsCount}</span>
                                        <span>Playing XI / Points Rows:</span>
                                        <span className="font-semibold text-right">
                                            {affected.playersInPlayingXI} / {affected.playersWithPoints}
                                        </span>
                                        <span>Weeks (Finalized):</span>
                                        <span className="font-semibold text-right">
                                            {affected.weekDataCount} ({affected.finalizedWeeksCount})
                                        </span>
                                    </div>
                                    {(affected.auctionActive || affected.rtmPending || affected.setStateActive) && (
                                        <p className="text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1">
                                            Active auction/RTM/set timers will be stopped and invalidated before reset.
                                        </p>
                                    )}
                                </div>

                                <div className="p-3.5 rounded-lg bg-emerald-50/40 border border-emerald-200/80 space-y-2">
                                    <p className="font-semibold text-emerald-900 uppercase tracking-wider text-[11px]">
                                        Strictly Preserved
                                    </p>
                                    <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[#111827] tabular-nums">
                                        <span>Parent / Season ID:</span>
                                        <span className="font-semibold text-right truncate">
                                            S{preserved.seasonNumber} ({preserved.parentTournamentName})
                                        </span>
                                        <span>Teams &amp; Logos:</span>
                                        <span className="font-semibold text-right">{preserved.teamCount}</span>
                                        <span>Owner Memberships:</span>
                                        <span className="font-semibold text-right">{preserved.membershipsCount}</span>
                                        <span>Season Player Pool:</span>
                                        <span className="font-semibold text-right">{preserved.playerPoolCount}</span>
                                        <span>Prev-Season Source Links:</span>
                                        <span className="font-semibold text-right">{preserved.formerEligibleCount}</span>
                                        <span>RTM Eligible Players:</span>
                                        <span className="font-semibold text-right">{preserved.rtmEligiblePlayersCount}</span>
                                        <span>Retention Mode:</span>
                                        <span className="font-semibold text-right">
                                            {preserved.retentionConfig?.pricingMode || 'None'}
                                        </span>
                                        <span>Initial Purse / Limits:</span>
                                        <span className="font-semibold text-right">
                                            ₹{preserved.auctionConfig?.defaultPurse ?? 120} Cr · {preserved.auctionConfig?.maxSquadSize ?? 25}/{preserved.auctionConfig?.maxOverseas ?? 8}
                                        </span>
                                        <span>Base RTM Cards / Team:</span>
                                        <span className="font-semibold text-right">
                                            {preserved.retentionConfig?.baseRtmCards ?? 0}
                                        </span>
                                        <span>Audit Log Entries:</span>
                                        <span className="font-semibold text-right">{preserved.auditLogEntriesCount}</span>
                                    </div>
                                </div>
                            </div>
                        )}

                        {/* Actions */}
                        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-red-100">
                            <div className="flex flex-wrap items-center gap-2">
                                {!isTestSeason && eligibleToDesignate && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setDesignateConfirmName('');
                                            setDesignateReason('');
                                            setShowDesignateModal(true);
                                        }}
                                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold"
                                    >
                                        <ShieldCheck size={14} />
                                        Designate as TEST Season
                                    </button>
                                )}

                                {isTestSeason && (
                                    <button
                                        type="button"
                                        disabled={designating}
                                        onClick={() => handleToggleTestMode(false)}
                                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white hover:bg-slate-50 border border-[#E2E8F0] text-slate-700 text-xs font-medium disabled:opacity-50"
                                    >
                                        <Lock size={13} />
                                        Remove TEST Designation
                                    </button>
                                )}
                            </div>

                            <button
                                type="button"
                                disabled={!eligibleToReset || resetting}
                                onClick={() => {
                                    setResetConfirmName('');
                                    setResetExplicitChecked(false);
                                    setResetReason('');
                                    setShowResetModal(true);
                                }}
                                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#DC2626] hover:bg-red-700 disabled:bg-slate-100 disabled:text-[#94A3B8] disabled:cursor-not-allowed text-white text-xs sm:text-sm font-semibold"
                            >
                                <RotateCcw size={14} />
                                Reset Season
                            </button>
                        </div>
                    </>
                )}
            </div>
            </>
            )}

            {/* Designate TEST Season Modal */}
            {showDesignateModal && (
                <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4">
                    <div className="w-full max-w-md max-h-[90dvh] overflow-y-auto bg-white border border-[#E2E8F0] rounded-t-2xl sm:rounded-xl shadow-xl pb-safe">
                        <div className="px-4 sm:px-5 py-3.5 border-b border-[#E2E8F0] flex items-center justify-between">
                            <h4 className="text-sm font-semibold text-[#111827]">
                                Designate Season as TEST
                            </h4>
                            <button
                                type="button"
                                onClick={() => setShowDesignateModal(false)}
                                className="p-1 rounded-md text-[#64748B] hover:bg-slate-100"
                            >
                                <X size={16} />
                            </button>
                        </div>
                        <div className="p-4 sm:p-5 space-y-3.5 text-xs">
                            <p className="text-[#475569] leading-relaxed">
                                Only explicitly designated TEST seasons may be reset. Test status is never inferred from a season name. Confirm by typing the exact season name:
                            </p>
                            <p className="px-2.5 py-1.5 rounded bg-slate-100 font-mono font-semibold text-[#111827] select-all">
                                {expectedName}
                            </p>
                            <input
                                type="text"
                                value={designateConfirmName}
                                onChange={(e) => setDesignateConfirmName(e.target.value)}
                                placeholder="Type exact season name..."
                                className="w-full h-9 px-3 rounded-lg border border-[#E2E8F0] text-sm text-[#111827] focus:outline-none focus:border-amber-600"
                            />
                            <input
                                type="text"
                                value={designateReason}
                                onChange={(e) => setDesignateReason(e.target.value)}
                                placeholder="Reason (optional, logged in audit trail)"
                                className="w-full h-9 px-3 rounded-lg border border-[#E2E8F0] text-xs text-[#111827] focus:outline-none focus:border-amber-600"
                            />
                            <div className="flex items-center justify-end gap-2 pt-2">
                                <button
                                    type="button"
                                    onClick={() => setShowDesignateModal(false)}
                                    className="px-3.5 py-2 rounded-lg border border-[#E2E8F0] text-xs font-medium text-[#475569]"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    disabled={designating || designateConfirmName.trim() !== expectedName}
                                    onClick={() => handleToggleTestMode(true)}
                                    className="px-4 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-45 text-white text-xs font-semibold"
                                >
                                    {designating ? 'Saving...' : 'Confirm TEST Designation'}
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Final Irreversible Reset Modal */}
            {showResetModal && (
                <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4">
                    <form
                        onSubmit={handleExecuteReset}
                        className="w-full max-w-md max-h-[90dvh] overflow-y-auto bg-white border border-red-200 rounded-t-2xl sm:rounded-xl shadow-2xl pb-safe"
                    >
                        <div className="px-4 sm:px-5 py-3.5 bg-red-50 border-b border-red-200 flex items-center justify-between">
                            <h4 className="text-sm font-semibold text-[#991B1B] inline-flex items-center gap-1.5">
                                <AlertTriangle size={15} /> Irreversible Season Reset
                            </h4>
                            <button
                                type="button"
                                onClick={() => setShowResetModal(false)}
                                className="p-1 rounded-md text-[#991B1B] hover:bg-red-100"
                            >
                                <X size={16} />
                            </button>
                        </div>

                        <div className="p-4 sm:p-5 space-y-3.5 text-xs">
                            <p className="text-[#7F1D1D] leading-relaxed">
                                This immediately stops active auction/RTM timers, clears all bids, purchases, retentions, RTM usage, trades, Playing XI, points, and weeks for <strong>{expectedName}</strong>, and returns it to <strong>NOT_STARTED / OPEN</strong>. Teams, owners, configs, player pool, previous-season links, and audit logs remain preserved.
                            </p>

                            <div>
                                <label className="block font-medium text-[#111827] mb-1">
                                    Type <span className="font-mono font-bold select-all">{expectedName}</span> to confirm:
                                </label>
                                <input
                                    type="text"
                                    required
                                    value={resetConfirmName}
                                    onChange={(e) => setResetConfirmName(e.target.value)}
                                    placeholder={expectedName}
                                    className="w-full h-9 px-3 rounded-lg border border-red-300 text-sm text-[#111827] focus:outline-none focus:border-[#DC2626]"
                                />
                            </div>

                            <div>
                                <label className="block font-medium text-[#111827] mb-1">
                                    Audit Reason (Optional)
                                </label>
                                <input
                                    type="text"
                                    value={resetReason}
                                    onChange={(e) => setResetReason(e.target.value)}
                                    placeholder="e.g. Starting fresh mock auction rehearsal"
                                    className="w-full h-9 px-3 rounded-lg border border-[#E2E8F0] text-xs text-[#111827] focus:outline-none focus:border-[#059669]"
                                />
                            </div>

                            <label className="flex items-start gap-2 p-2.5 rounded-lg bg-red-50 border border-red-200 cursor-pointer">
                                <input
                                    type="checkbox"
                                    checked={resetExplicitChecked}
                                    onChange={(e) => setResetExplicitChecked(e.target.checked)}
                                    className="mt-0.5 rounded border-red-300 text-[#DC2626]"
                                />
                                <span className="text-[#7F1D1D] font-medium">
                                    I understand this action permanently wipes all gameplay progress in this test season and cannot be undone.
                                </span>
                            </label>

                            <div className="flex items-center justify-end gap-2 pt-1">
                                <button
                                    type="button"
                                    onClick={() => setShowResetModal(false)}
                                    className="px-3.5 py-2 rounded-lg border border-[#E2E8F0] text-xs font-medium text-[#475569]"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    disabled={
                                        resetting ||
                                        !resetExplicitChecked ||
                                        resetConfirmName.trim() !== expectedName
                                    }
                                    className="px-4 py-2 rounded-lg bg-[#DC2626] hover:bg-red-700 disabled:opacity-40 text-white text-xs font-semibold"
                                >
                                    {resetting ? 'Resetting Season...' : 'Confirm & Reset Season'}
                                </button>
                            </div>
                        </div>
                    </form>
                </div>
            )}
        </div>
    );
};

export default SeasonResetDangerZone;
