import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    Shield,
    Lock,
    Plus,
    Minus,
    ArrowUp,
    ArrowDown,
    AlertTriangle,
    CheckCircle2,
    Sparkles,
    RotateCcw,
    Clock,
    Plane
} from 'lucide-react';
import { useSocket } from '../context/SocketContext';
import { useAuth } from '../context/AuthContext';
import { getMyTeamRetention, submitFinalRetention } from '../services/api';
import { decodeJwtPayload } from '../utils/jwt';
import { PageErrorState } from '../components/FormFeedback';
import ConfirmDialog from '../components/admin/ConfirmDialog';
import TeamLogo from '../components/TeamLogo';
import { extractApiError, retryReadOperation } from '../utils/errorHandling';
import {
    buildRetentionDraftKey,
    loadScopedRetentionDraft,
    saveScopedRetentionDraft,
    clearScopedRetentionDraft,
    calculateProvisionalRetentionSummary,
    computeDraftSlotPrice
} from '../utils/retentionDraft';
import notify from '../utils/notify';

const PRICING_MODE_LABELS = {
    PREDEFINED_SLOTS: 'Predefined Price',
    PREVIOUS_PRICE: 'Previous Price'
};

function formatPricingModeLabel(mode) {
    return PRICING_MODE_LABELS[mode] || mode || 'Not Configured';
}

function decodeSeasonId() {
    const token = localStorage.getItem('token');
    const payload = decodeJwtPayload(token);
    return payload?.seasonId || payload?.tournamentId || null;
}

const RetentionPage = () => {
    const { socket } = useSocket();
    const { user } = useAuth();
    const seasonId = decodeSeasonId();

    const [loading, setLoading] = useState(true);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState('');
    const [successMsg, setSuccessMsg] = useState('');
    const [state, setState] = useState(null);
    const [draftIds, setDraftIds] = useState([]);
    const [showConfirmModal, setShowConfirmModal] = useState(false);
    const [submitAttemptKey, setSubmitAttemptKey] = useState('');

    const initializedDraftKeyRef = useRef(null);

    const loadRetention = useCallback(async () => {
        if (!seasonId) {
            setLoading(false);
            setError('Retention is only available inside a Season 2+ session.');
            return;
        }
        setLoading(true);
        setError('');
        try {
            const data = await retryReadOperation(() => getMyTeamRetention(seasonId));
            setState(data);
        } catch (err) {
            setError(extractApiError(err, 'Failed to load retention state.').message);
        } finally {
            setLoading(false);
        }
    }, [seasonId]);

    useEffect(() => {
        loadRetention();
    }, [loadRetention]);

    useEffect(() => {
        if (!socket || !seasonId) return;

        const handleRefresh = () => loadRetention();
        socket.on('retention:submitted', handleRefresh);
        socket.on('retention:updated', handleRefresh);
        socket.on('retention:locked', handleRefresh);
        socket.on('rtm:cards_updated', handleRefresh);
        socket.on('connect', handleRefresh);

        return () => {
            socket.off('retention:submitted', handleRefresh);
            socket.off('retention:updated', handleRefresh);
            socket.off('retention:locked', handleRefresh);
            socket.off('rtm:cards_updated', handleRefresh);
            socket.off('connect', handleRefresh);
        };
    }, [socket, seasonId, loadRetention]);

    const storageKey = useMemo(() => {
        if (!state || !seasonId) return null;
        return buildRetentionDraftKey({
            userId: user?.id || user?._id || user?.userId,
            seasonId,
            teamCode: state.teamCode,
            configVersion: state.configVersion
        });
    }, [user, seasonId, state]);

    useEffect(() => {
        if (!state || !storageKey) return;

        if (state.retentionSubmitted || state.isPhaseClosed) {
            clearScopedRetentionDraft(storageKey);
            setDraftIds([]);
            setShowConfirmModal(false);
            initializedDraftKeyRef.current = storageKey;
            return;
        }

        if (initializedDraftKeyRef.current !== storageKey) {
            initializedDraftKeyRef.current = storageKey;
            const stored = loadScopedRetentionDraft(
                storageKey,
                state.eligiblePlayers || [],
                Number(state.maxRetentions || 0)
            );
            if (stored.length > 0) {
                setDraftIds(stored);
            } else if (state.isLegacyPartial && Array.isArray(state.selectedRetentions) && state.selectedRetentions.length > 0) {
                const legacyOrdered = [...state.selectedRetentions]
                    .sort((a, b) => Number(a.order) - Number(b.order))
                    .map((r) => String(r.player?._id || r.player))
                    .filter(Boolean);
                setDraftIds(legacyOrdered);
                saveScopedRetentionDraft(storageKey, legacyOrdered);
            } else {
                setDraftIds([]);
            }
        }
    }, [state, storageKey]);

    const updateDraftIds = useCallback(
        (updater) => {
            setDraftIds((prev) => {
                const next = typeof updater === 'function' ? updater(prev) : updater;
                if (storageKey) saveScopedRetentionDraft(storageKey, next);
                return next;
            });
            setSubmitAttemptKey('');
        },
        [storageKey]
    );

    const draftSummary = useMemo(() => {
        if (!state) return null;
        return calculateProvisionalRetentionSummary({
            draftIds,
            eligiblePlayers: state.eligiblePlayers || [],
            retentionConfig: state.retentionConfig || {},
            totalPurse: state.totalPurse || 120,
            maxOverseas: state.maxOverseas ?? 8,
            rtmBreakdown: state.rtmBreakdown || {}
        });
    }, [draftIds, state]);

    const handleToggleDraftPlayer = (playerId) => {
        if (!state || state.retentionSubmitted || state.isPhaseClosed || submitting) return;
        const sid = String(playerId);
        setError('');
        updateDraftIds((prev) => {
            if (prev.includes(sid)) {
                return prev.filter((id) => id !== sid);
            }
            if (prev.length >= Number(state.maxRetentions || 0)) {
                notify.error(`Maximum ${state.maxRetentions} retentions allowed.`);
                return prev;
            }
            return [...prev, sid];
        });
    };

    const handleMoveSlot = (index, direction) => {
        if (!state || state.retentionSubmitted || state.isPhaseClosed || submitting) return;
        const target = index + direction;
        updateDraftIds((prev) => {
            if (target < 0 || target >= prev.length) return prev;
            const copy = [...prev];
            const [item] = copy.splice(index, 1);
            copy.splice(target, 0, item);
            return copy;
        });
    };

    const handleClearDraft = () => {
        if (!state || state.retentionSubmitted || state.isPhaseClosed || submitting) return;
        setError('');
        updateDraftIds([]);
    };

    const handleOpenConfirm = () => {
        if (!state || !draftSummary || state.retentionSubmitted || state.isPhaseClosed) return;
        setError('');
        if (!draftSummary.isValid) {
            if (draftSummary.exceedsMax) {
                return setError(`You can select at most ${draftSummary.maxRetentions} player(s).`);
            }
            if (draftSummary.exceedsOverseas) {
                return setError(`Selected overseas players exceed limit (${state.maxOverseas ?? 8}).`);
            }
            if (draftSummary.exceedsPurse) {
                return setError(`Selected cost (₹${draftSummary.totalCost} Cr) exceeds total purse (₹${draftSummary.totalPurse} Cr).`);
            }
            if (draftSummary.hasPriceError) {
                return setError('One or more selected players have invalid retention pricing.');
            }
        }
        const key = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `ret_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
        setSubmitAttemptKey(key);
        setShowConfirmModal(true);
    };

    const handleConfirmFinalSubmit = async () => {
        if (!state || submitting) return;
        setSubmitting(true);
        setError('');
        setSuccessMsg('');
        try {
            const keyToSend = submitAttemptKey || `ret_${Date.now()}`;
            if (!submitAttemptKey) setSubmitAttemptKey(keyToSend);

            await submitFinalRetention(seasonId, {
                retainedPlayerIds: draftIds,
                expectedConfigVersion: state.configVersion,
                idempotencyKey: keyToSend
            });

            if (storageKey) clearScopedRetentionDraft(storageKey);
            setShowConfirmModal(false);
            setDraftIds([]);
            setSuccessMsg('Final retention submitted and permanently locked.');
            notify.success('Final retention submitted and locked.');
            await loadRetention();
        } catch (err) {
            const code = err?.response?.data?.code;
            const msg = extractApiError(err, 'Failed to confirm final retention.').message;
            setError(msg);
            notify.error(msg);
            if (code === 'RETENTION_CONFIG_CHANGED' || code === 'RETENTION_ALREADY_SUBMITTED' || code === 'RETENTION_PHASE_CLOSED') {
                setShowConfirmModal(false);
                await loadRetention();
            }
        } finally {
            setSubmitting(false);
        }
    };

    if (loading) {
        return <div className="p-8 text-center text-gray-500 text-sm font-medium">Loading Retention Center...</div>;
    }

    if (!state) {
        return (
            <div className="max-w-3xl mx-auto p-6">
                <PageErrorState
                    title="Retention Not Available"
                    message={error || 'This tournament does not use Season 2+ retention.'}
                    onRetry={seasonId ? loadRetention : null}
                    retrying={loading}
                />
            </div>
        );
    }

    const {
        teamCode,
        teamName,
        teamLogo,
        seasonName,
        retentionLocked,
        isPhaseActive,
        isPhaseClosed,
        retentionEndAt,
        retentionSubmitted,
        retentionSubmittedAt,
        isLegacyPartial,
        retentionConfig,
        maxRetentions,
        maxOverseas = 8,
        retentionCost: serverCost = 0,
        totalPurse = 120,
        postRetentionPurse: serverPostRetentionPurse,
        remainingPurse: serverRemainingPurse,
        expectedRtmCards: serverRtmCards,
        retentionSummary,
        currentBalances,
        selectedRetentions = [],
        eligiblePlayers = []
    } = state;

    const isReadOnly = Boolean(retentionSubmitted || isPhaseClosed);
    const activeItems = isReadOnly
        ? [...selectedRetentions].sort((a, b) => Number(a.order) - Number(b.order))
        : (draftSummary?.items || []);

    const computedPostRetentionPurse =
        retentionSummary?.postRetentionPurse ??
        serverPostRetentionPurse ??
        Number((Number(totalPurse || 120) - Number(serverCost || 0)).toFixed(2));
    const allocatedRtmAtRetention = retentionSummary?.allocatedRtmCards ?? serverRtmCards;
    const livePurse = currentBalances?.remainingPurse ?? serverRemainingPurse;
    const liveRtm = currentBalances?.remainingRtmCards ?? serverRtmCards;
    const usedRtm = Number(currentBalances?.usedRtmCards || 0);
    const hasPostRetentionChanges =
        isReadOnly &&
        (Math.abs(Number(livePurse ?? computedPostRetentionPurse) - Number(computedPostRetentionPurse)) > 0.001 || usedRtm > 0);

    const displayCount = isReadOnly ? activeItems.length : (draftSummary?.selectedCount || 0);
    const displaySlotsLeft = isReadOnly
        ? Math.max(0, maxRetentions - activeItems.length)
        : (draftSummary?.remainingSlots ?? maxRetentions);
    const displayCost = isReadOnly ? Number(serverCost || 0) : (draftSummary?.totalCost ?? 0);
    const displayPurseLeft = isReadOnly ? computedPostRetentionPurse : (draftSummary?.remainingPurse ?? totalPurse);
    const displayRtm = isReadOnly ? allocatedRtmAtRetention : (draftSummary?.rtmProjection?.expectedAvailableRtm ?? serverRtmCards);

    const renderPlayerRowAction = (p, sid, draftIndex, isSelectedDraft, finalizedEntry, cannotSelect) => {
        if (retentionSubmitted) {
            return finalizedEntry ? (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-700 text-[11px] font-bold whitespace-nowrap">
                    <Lock size={11} /> Retained #{finalizedEntry.order}
                </span>
            ) : (
                <span className="text-[11px] font-semibold text-gray-400 whitespace-nowrap">Released</span>
            );
        }
        if (isPhaseClosed) {
            return <span className="text-[11px] font-semibold text-gray-400">Closed</span>;
        }
        if (isSelectedDraft) {
            return (
                <button
                    type="button"
                    onClick={() => handleToggleDraftPlayer(sid)}
                    disabled={submitting}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-red-100 hover:bg-red-200 text-red-700 font-bold text-xs whitespace-nowrap"
                >
                    <Minus size={13} /> Remove #{draftIndex + 1}
                </button>
            );
        }
        return (
            <button
                type="button"
                disabled={cannotSelect}
                onClick={() => handleToggleDraftPlayer(sid)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white font-bold text-xs whitespace-nowrap"
            >
                <Plus size={14} /> Select
            </button>
        );
    };

    return (
        <div className="max-w-7xl mx-auto px-1 sm:px-4 md:px-6 py-2 sm:py-6 space-y-4 sm:space-y-5">
            {/* Compact Header + Consolidated Status */}
            <header className="bg-white rounded-2xl border border-gray-100 shadow-sm p-3.5 sm:p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                        {teamLogo ? (
                            <TeamLogo
                                src={teamLogo}
                                alt={teamName || teamCode}
                                className="w-10 h-10 sm:w-12 sm:h-12 rounded-xl border border-gray-200 bg-white p-1 object-contain shrink-0"
                            />
                        ) : (
                            <Shield className="text-blue-600 shrink-0" size={28} />
                        )}
                        <div className="min-w-0">
                            <h1 className="text-lg sm:text-2xl font-black text-gray-900 leading-tight truncate">
                                {teamCode} Retention
                            </h1>
                            <p className="text-[11px] sm:text-xs text-gray-500 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                {seasonName && <span>{seasonName}</span>}
                                <span>
                                    Mode: <strong className="text-gray-700">{formatPricingModeLabel(retentionConfig?.pricingMode)}</strong>
                                </span>
                                {retentionEndAt && (
                                    <span className="inline-flex items-center gap-1">
                                        <Clock size={11} /> {new Date(retentionEndAt).toLocaleString()}
                                    </span>
                                )}
                            </p>
                        </div>
                    </div>

                    {retentionSubmitted ? (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-100 text-emerald-800 font-bold text-xs shrink-0">
                            <Lock size={13} /> Locked &amp; Completed
                        </span>
                    ) : isPhaseClosed || retentionLocked ? (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-100 text-amber-800 font-bold text-xs shrink-0">
                            <Lock size={13} /> Window Closed
                        </span>
                    ) : (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-100 text-blue-800 font-bold text-xs shrink-0">
                            Draft Open · {displaySlotsLeft} left
                        </span>
                    )}
                </div>

                {/* Single consolidated status line (no repeated banners) */}
                {retentionSubmitted && retentionSubmittedAt && (
                    <p className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-2 font-medium">
                        Finalized {new Date(retentionSubmittedAt).toLocaleString()}. Purse and RTM figures below reflect your retention outcome.
                    </p>
                )}
                {!retentionSubmitted && isPhaseClosed && (
                    <p className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 font-medium">
                        Retention window is closed for this season; edits are disabled.
                    </p>
                )}
                {!isReadOnly && (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 bg-blue-50/70 border border-blue-200 rounded-xl p-3">
                        <p className="text-xs text-blue-900">
                            Draft changes stay local until you confirm <strong>Review &amp; Retain</strong>.
                            {isLegacyPartial && ' (Existing pre-upgrade draft loaded.)'}
                        </p>
                        {isPhaseActive && (
                            <button
                                type="button"
                                onClick={handleOpenConfirm}
                                disabled={submitting || !draftSummary?.isValid}
                                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white font-bold text-xs shadow-sm shrink-0"
                            >
                                <CheckCircle2 size={14} />
                                Review &amp; Retain ({displayCount}/{maxRetentions})
                            </button>
                        )}
                    </div>
                )}
            </header>

            {error && (
                <div className="p-3 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-xs sm:text-sm flex items-center gap-2">
                    <AlertTriangle size={16} className="shrink-0" />
                    <span>{error}</span>
                </div>
            )}
            {successMsg && (
                <div className="p-3 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs sm:text-sm flex items-center gap-2">
                    <CheckCircle2 size={16} className="shrink-0" />
                    <span>{successMsg}</span>
                </div>
            )}

            {/* Compact Summary Metrics (2x2 + compact RTM strip on mobile, 5 cols desktop) */}
            <div className="grid grid-cols-2 md:grid-cols-5 gap-2.5 sm:gap-3.5">
                <div className="bg-white rounded-2xl p-3 sm:p-4 border border-gray-100 shadow-sm">
                    <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">
                        {isReadOnly ? 'Retained' : 'Selected'}
                    </p>
                    <p className="text-xl sm:text-2xl font-black text-gray-900 tabular-nums mt-0.5">
                        {displayCount} <span className="text-sm font-bold text-gray-400">/ {maxRetentions}</span>
                    </p>
                </div>
                <div className="bg-white rounded-2xl p-3 sm:p-4 border border-gray-100 shadow-sm">
                    <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">Unused Slots</p>
                    <p className="text-xl sm:text-2xl font-black text-blue-600 tabular-nums mt-0.5">{displaySlotsLeft}</p>
                </div>
                <div className="bg-white rounded-2xl p-3 sm:p-4 border border-gray-100 shadow-sm">
                    <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">
                        {isReadOnly ? 'Retention Spend' : 'Est. Cost'}
                    </p>
                    <p className="text-xl sm:text-2xl font-black text-gray-900 tabular-nums mt-0.5 whitespace-nowrap">₹{displayCost} Cr</p>
                </div>
                <div className="bg-white rounded-2xl p-3 sm:p-4 border border-gray-100 shadow-sm">
                    <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">
                        {isReadOnly ? 'Post-Ret. Purse' : 'Projected Purse'}
                    </p>
                    <p className={`text-xl sm:text-2xl font-black tabular-nums mt-0.5 whitespace-nowrap ${displayPurseLeft < 0 ? 'text-red-600' : 'text-emerald-600'}`}>
                        ₹{displayPurseLeft} Cr
                    </p>
                </div>
                <div className="col-span-2 md:col-span-1 bg-amber-50/60 md:bg-white rounded-2xl p-3 sm:p-4 border border-amber-200/80 md:border-gray-100 shadow-sm flex md:block items-center justify-between">
                    <p className="text-[10px] font-bold text-amber-700 md:text-gray-400 uppercase tracking-wider flex items-center gap-1">
                        <Sparkles size={12} className="text-amber-500" />
                        {isReadOnly ? 'RTM Allocated' : 'Projected RTM'}
                    </p>
                    <p className="text-xl sm:text-2xl font-black text-amber-600 tabular-nums md:mt-0.5">{displayRtm}</p>
                </div>
            </div>

            {/* Honest Distinction: Post-Retention vs Live Auction Balance */}
            {hasPostRetentionChanges && (
                <div className="bg-slate-50 border border-slate-200 rounded-xl px-3.5 py-2.5 text-xs text-slate-700 flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold">Live Auction Balance (updated after retention):</span>
                    <span className="tabular-nums font-bold text-slate-900">
                        Purse ₹{livePurse} Cr left · {liveRtm} RTM left{usedRtm > 0 ? ` (${usedRtm} used)` : ''}
                    </span>
                </div>
            )}

            {/* Draft Validation Errors */}
            {!isReadOnly && draftSummary && !draftSummary.isValid && (
                <div className="p-3 rounded-2xl bg-red-50 border border-red-200 text-red-800 text-xs font-medium space-y-1">
                    {draftSummary.exceedsPurse && (
                        <p>Total draft spend (₹{draftSummary.totalCost} Cr) exceeds your available ₹{draftSummary.totalPurse} Cr purse.</p>
                    )}
                    {draftSummary.exceedsOverseas && (
                        <p>Selected overseas players ({draftSummary.overseasCount}) exceed limit of {maxOverseas}.</p>
                    )}
                    {draftSummary.exceedsMax && (
                        <p>Selected count ({draftSummary.selectedCount}) exceeds max {maxRetentions}.</p>
                    )}
                    {draftSummary.hasPriceError && (
                        <p>One or more selected players cannot be priced under the active retention rules.</p>
                    )}
                </div>
            )}

            {/* Selected / Final Retained Players */}
            <section className="bg-white rounded-2xl sm:rounded-3xl p-4 sm:p-5 border border-gray-100 shadow-sm space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <h2 className="text-base sm:text-lg font-black text-gray-900">
                            {retentionSubmitted ? 'Final Retained Squad' : 'Your Selection (Draft)'}
                        </h2>
                        {!isReadOnly && retentionConfig?.pricingMode === 'PREDEFINED_SLOTS' && activeItems.length > 1 && (
                            <p className="text-[11px] text-gray-500 mt-0.5">
                                Slot order determines predefined retention prices. Use arrows to reorder.
                            </p>
                        )}
                    </div>
                    {!isReadOnly && draftIds.length > 0 && (
                        <button
                            type="button"
                            onClick={handleClearDraft}
                            disabled={submitting}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-bold"
                        >
                            <RotateCcw size={13} /> Clear
                        </button>
                    )}
                </div>

                {activeItems.length === 0 ? (
                    <div className="p-4 rounded-xl bg-gray-50 border border-dashed border-gray-200 text-xs sm:text-sm text-gray-600 flex flex-wrap items-center justify-between gap-3">
                        <span>
                            {retentionSubmitted
                                ? `0 players retained. ${displaySlotsLeft} unused slot${displaySlotsLeft === 1 ? '' : 's'} converted to RTM cards.`
                                : 'No players selected yet. Pick players below or submit 0 retentions for full purse and max RTM cards.'}
                        </span>
                        {!isReadOnly && isPhaseActive && (
                            <button
                                type="button"
                                onClick={handleOpenConfirm}
                                className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
                            >
                                Submit 0 Players
                            </button>
                        )}
                    </div>
                ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5 sm:gap-3">
                        {activeItems.map((item, idx) => (
                            <div
                                key={item.player._id}
                                className={`p-3 rounded-xl border flex items-center justify-between gap-2.5 ${
                                    retentionSubmitted
                                        ? 'border-emerald-200 bg-emerald-50/40'
                                        : 'border-blue-200 bg-blue-50/40'
                                }`}
                            >
                                <div className="min-w-0">
                                    <div className="flex items-center gap-1.5">
                                        <span
                                            className={`text-[10px] font-black uppercase px-2 py-0.5 rounded-full ${
                                                retentionSubmitted
                                                    ? 'bg-emerald-100 text-emerald-700'
                                                    : 'bg-blue-100 text-blue-700'
                                            }`}
                                        >
                                            Slot #{item.order}
                                        </span>
                                        {item.player.isOverseas && (
                                            <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-amber-700 bg-amber-100 px-1.5 py-0.5 rounded-full">
                                                <Plane size={9} /> OS
                                            </span>
                                        )}
                                    </div>
                                    <h3 className="font-bold text-sm text-gray-900 mt-1 truncate">{item.player.name}</h3>
                                    <p className="text-xs text-gray-600">
                                        {item.player.role} ·{' '}
                                        {item.price != null ? (
                                            <strong className="text-gray-900 whitespace-nowrap">₹{item.price} Cr</strong>
                                        ) : (
                                            <span className="text-red-600">{item.priceError}</span>
                                        )}
                                    </p>
                                </div>
                                {!isReadOnly && (
                                    <div className="flex items-center gap-1 shrink-0">
                                        {activeItems.length > 1 && (
                                            <>
                                                <button
                                                    type="button"
                                                    onClick={() => handleMoveSlot(idx, -1)}
                                                    disabled={idx === 0 || submitting}
                                                    className="p-1.5 rounded-lg bg-white border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-35"
                                                    title="Move to earlier slot"
                                                >
                                                    <ArrowUp size={13} />
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => handleMoveSlot(idx, 1)}
                                                    disabled={idx === activeItems.length - 1 || submitting}
                                                    className="p-1.5 rounded-lg bg-white border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-35"
                                                    title="Move to later slot"
                                                >
                                                    <ArrowDown size={13} />
                                                </button>
                                            </>
                                        )}
                                        <button
                                            type="button"
                                            disabled={submitting}
                                            onClick={() => handleToggleDraftPlayer(item.player._id)}
                                            className="p-1.5 rounded-lg bg-red-100 hover:bg-red-200 text-red-700 disabled:opacity-50"
                                            title="Deselect player"
                                        >
                                            <Minus size={13} />
                                        </button>
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>
                )}
            </section>

            {/* Eligible Former Squad Players */}
            <section className="bg-white rounded-2xl sm:rounded-3xl p-4 sm:p-5 border border-gray-100 shadow-sm space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-base sm:text-lg font-black text-gray-900">
                        Eligible Former Players ({eligiblePlayers.length})
                    </h2>
                </div>

                {eligiblePlayers.length === 0 ? (
                    <p className="text-sm text-gray-500">No eligible former players found for {teamCode}.</p>
                ) : (
                    <>
                        {/* Mobile Cards */}
                        <div className="md:hidden divide-y divide-gray-100 border border-gray-100 rounded-xl overflow-hidden">
                            {eligiblePlayers.map((p) => {
                                const sid = String(p._id);
                                const draftIndex = draftIds.indexOf(sid);
                                const isSelectedDraft = !isReadOnly && draftIndex !== -1;
                                const finalizedEntry = retentionSubmitted
                                    ? selectedRetentions.find((r) => String(r.player?._id || r.player) === sid)
                                    : null;

                                let slotPriceDisplay = null;
                                let slotPriceError = null;
                                if (finalizedEntry) {
                                    slotPriceDisplay = finalizedEntry.price;
                                } else if (isSelectedDraft) {
                                    const calc = computeDraftSlotPrice(retentionConfig, draftIndex + 1, p);
                                    slotPriceDisplay = calc.price;
                                    slotPriceError = calc.error;
                                } else if (!isReadOnly && draftIds.length < maxRetentions) {
                                    const calc = computeDraftSlotPrice(retentionConfig, draftIds.length + 1, p);
                                    slotPriceDisplay = calc.price;
                                    slotPriceError = calc.error;
                                }

                                const cannotSelect =
                                    isReadOnly ||
                                    !isPhaseActive ||
                                    (!isSelectedDraft && (draftIds.length >= maxRetentions || Boolean(slotPriceError)));

                                return (
                                    <div
                                        key={sid}
                                        className={`p-3 flex items-center justify-between gap-2.5 ${isSelectedDraft ? 'bg-blue-50/40' : 'bg-white'}`}
                                    >
                                        <div className="min-w-0 flex-1">
                                            <div className="flex items-center gap-1.5">
                                                <p className="font-bold text-sm text-gray-900 truncate">{p.name}</p>
                                                {p.isOverseas && <Plane size={11} className="text-amber-600 shrink-0" />}
                                            </div>
                                            <p className="text-[11px] text-gray-500 mt-0.5 flex flex-wrap items-center gap-x-2">
                                                <span>{p.role}</span>
                                                <span className="tabular-nums whitespace-nowrap">
                                                    Prev: {p.formerSoldPrice != null ? `₹${p.formerSoldPrice} Cr` : '—'}
                                                </span>
                                                {slotPriceError ? (
                                                    <span className="text-red-500 font-medium">{slotPriceError}</span>
                                                ) : slotPriceDisplay != null ? (
                                                    <strong className="text-blue-700 tabular-nums whitespace-nowrap">
                                                        Slot: ₹{slotPriceDisplay} Cr
                                                    </strong>
                                                ) : null}
                                            </p>
                                        </div>
                                        <div className="shrink-0">
                                            {renderPlayerRowAction(p, sid, draftIndex, isSelectedDraft, finalizedEntry, cannotSelect)}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>

                        {/* Desktop Table */}
                        <div className="hidden md:block overflow-x-auto">
                            <table className="w-full text-left text-sm">
                                <thead>
                                    <tr className="text-xs uppercase text-gray-400 border-b border-gray-100">
                                        <th className="py-3 pr-4">Player</th>
                                        <th className="py-3 px-3">Role</th>
                                        <th className="py-3 px-3">Origin</th>
                                        <th className="py-3 px-3 text-right">Prev Price</th>
                                        <th className="py-3 px-3 text-right">Slot Price</th>
                                        <th className="py-3 pl-3 text-right">Status / Draft</th>
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-50">
                                    {eligiblePlayers.map((p) => {
                                        const sid = String(p._id);
                                        const draftIndex = draftIds.indexOf(sid);
                                        const isSelectedDraft = !isReadOnly && draftIndex !== -1;
                                        const finalizedEntry = retentionSubmitted
                                            ? selectedRetentions.find((r) => String(r.player?._id || r.player) === sid)
                                            : null;

                                        let slotPriceDisplay = null;
                                        let slotPriceError = null;
                                        if (finalizedEntry) {
                                            slotPriceDisplay = finalizedEntry.price;
                                        } else if (isSelectedDraft) {
                                            const calc = computeDraftSlotPrice(retentionConfig, draftIndex + 1, p);
                                            slotPriceDisplay = calc.price;
                                            slotPriceError = calc.error;
                                        } else if (!isReadOnly && draftIds.length < maxRetentions) {
                                            const calc = computeDraftSlotPrice(retentionConfig, draftIds.length + 1, p);
                                            slotPriceDisplay = calc.price;
                                            slotPriceError = calc.error;
                                        }

                                        const cannotSelect =
                                            isReadOnly ||
                                            !isPhaseActive ||
                                            (!isSelectedDraft && (draftIds.length >= maxRetentions || Boolean(slotPriceError)));

                                        return (
                                            <tr key={sid} className={`hover:bg-gray-50 ${isSelectedDraft ? 'bg-blue-50/40' : ''}`}>
                                                <td className="py-3 pr-4 font-bold text-gray-900">{p.name}</td>
                                                <td className="py-3 px-3 text-gray-600">{p.role}</td>
                                                <td className="py-3 px-3 text-gray-600">
                                                    {p.isOverseas ? (
                                                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700">
                                                            <Plane size={12} /> Overseas
                                                        </span>
                                                    ) : (
                                                        <span className="text-xs text-gray-500">Domestic</span>
                                                    )}
                                                </td>
                                                <td className="py-3 px-3 text-right text-gray-600 tabular-nums whitespace-nowrap">
                                                    {p.formerSoldPrice != null ? `₹${p.formerSoldPrice} Cr` : '—'}
                                                </td>
                                                <td className="py-3 px-3 text-right font-bold text-blue-700 tabular-nums whitespace-nowrap">
                                                    {slotPriceError ? (
                                                        <span className="text-xs font-medium text-red-500">{slotPriceError}</span>
                                                    ) : slotPriceDisplay != null ? (
                                                        `₹${slotPriceDisplay} Cr`
                                                    ) : (
                                                        '—'
                                                    )}
                                                </td>
                                                <td className="py-3 pl-3 text-right">
                                                    {renderPlayerRowAction(p, sid, draftIndex, isSelectedDraft, finalizedEntry, cannotSelect)}
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    </>
                )}
            </section>

            {/* Final Confirmation Preview Modal */}
            <ConfirmDialog
                open={showConfirmModal}
                title="Confirm Final Retention Decision"
                confirmLabel="Confirm Final Retention"
                cancelLabel="Edit Selection"
                variant="gold"
                maxWidthClass="max-w-xl"
                loading={submitting}
                onConfirm={handleConfirmFinalSubmit}
                onCancel={() => !submitting && setShowConfirmModal(false)}
            >
                {draftSummary && (
                    <div className="space-y-4 text-sm text-gray-800">
                        <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-semibold leading-relaxed">
                            This is your final retention decision. Once confirmed, you cannot add, remove or replace retained players.
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                                <span className="text-slate-500 block">Selected</span>
                                <strong className="text-slate-900 text-sm tabular-nums">
                                    {draftSummary.selectedCount} / {draftSummary.maxRetentions}
                                </strong>
                            </div>
                            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                                <span className="text-slate-500 block">Spend</span>
                                <strong className="text-slate-900 text-sm tabular-nums whitespace-nowrap">₹{draftSummary.totalCost} Cr</strong>
                            </div>
                            <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200">
                                <span className="text-emerald-700 block">Post-Ret. Purse</span>
                                <strong className="text-emerald-800 text-sm tabular-nums whitespace-nowrap">₹{draftSummary.remainingPurse} Cr</strong>
                            </div>
                            <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200">
                                <span className="text-amber-700 block">RTM Allocated</span>
                                <strong className="text-amber-800 text-sm tabular-nums">
                                    {draftSummary.rtmProjection.expectedAvailableRtm}
                                </strong>
                            </div>
                        </div>

                        <div className="space-y-1.5">
                            <p className="text-xs font-bold uppercase text-slate-500">Selected Retentions</p>
                            {draftSummary.items.length === 0 ? (
                                <p className="text-xs text-slate-600 p-3 rounded-lg bg-slate-50 border border-slate-200">
                                    0 players retained — all {draftSummary.releasedPlayers.length} eligible former players will enter the auction pool, and all {draftSummary.rtmProjection.unusedSlots} unused slot(s) will add to your RTM cards.
                                </p>
                            ) : (
                                <div className="max-h-40 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-lg bg-slate-50 px-3">
                                    {draftSummary.items.map((item) => (
                                        <div key={item.player._id} className="py-2 flex items-center justify-between text-xs">
                                            <span>
                                                <strong className="text-blue-700">Slot #{item.order}</strong>{' '}
                                                <strong className="text-slate-900">{item.player.name}</strong>{' '}
                                                <span className="text-slate-500">({item.player.role})</span>
                                            </span>
                                            <strong className="text-slate-900 tabular-nums whitespace-nowrap">₹{item.price} Cr</strong>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>

                        {draftSummary.releasedPlayers.length > 0 && draftSummary.items.length > 0 && (
                            <p className="text-xs text-slate-500">
                                Released to auction: {draftSummary.releasedPlayers.length} player(s). Unused slots added to RTM: {draftSummary.rtmProjection.unusedSlots}.
                            </p>
                        )}
                    </div>
                )}
            </ConfirmDialog>
        </div>
    );
};

export default RetentionPage;
