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

    // Sync local draft cleanly when state/config loads or when team completes/closes retention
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
        return <div className="p-8 text-center text-gray-500">Loading Retention Center...</div>;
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
        retentionCost: serverCost,
        totalPurse,
        remainingPurse: serverRemainingPurse,
        expectedRtmCards: serverRtmCards,
        selectedRetentions = [],
        eligiblePlayers = []
    } = state;

    const isReadOnly = Boolean(retentionSubmitted || isPhaseClosed);
    const activeItems = isReadOnly
        ? [...selectedRetentions].sort((a, b) => Number(a.order) - Number(b.order))
        : (draftSummary?.items || []);

    const displayCount = isReadOnly ? activeItems.length : (draftSummary?.selectedCount || 0);
    const displaySlotsLeft = isReadOnly
        ? Math.max(0, maxRetentions - activeItems.length)
        : (draftSummary?.remainingSlots ?? maxRetentions);
    const displayCost = isReadOnly ? serverCost : (draftSummary?.totalCost ?? 0);
    const displayPurseLeft = isReadOnly ? serverRemainingPurse : (draftSummary?.remainingPurse ?? totalPurse);
    const displayRtm = isReadOnly ? serverRtmCards : (draftSummary?.rtmProjection?.expectedAvailableRtm ?? serverRtmCards);

    return (
        <div className="max-w-7xl mx-auto p-4 md:p-8 space-y-6">
            <header className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3.5">
                    {teamLogo ? (
                        <TeamLogo
                            src={teamLogo}
                            alt={teamName || teamCode}
                            className="w-12 h-12 rounded-2xl border border-gray-200 bg-white p-1.5 object-contain shadow-sm"
                        />
                    ) : (
                        <Shield className="text-blue-600" size={32} />
                    )}
                    <div>
                        <h1 className="text-2xl md:text-3xl font-black text-gray-900">
                            {teamCode} — Retention Center
                        </h1>
                        <p className="text-sm text-gray-500 mt-0.5">
                            {seasonName ? `${seasonName} • ` : ''}
                            Pricing Mode: <span className="font-bold text-gray-700">{retentionConfig?.pricingMode || 'Not Configured'}</span>
                            {retentionEndAt && (
                                <span className="ml-2 inline-flex items-center gap-1 text-xs text-gray-500">
                                    <Clock size={12} /> Deadline: {new Date(retentionEndAt).toLocaleString()}
                                </span>
                            )}
                        </p>
                    </div>
                </div>

                {retentionSubmitted ? (
                    <span className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-emerald-100 text-emerald-800 font-bold text-sm">
                        <Lock size={16} /> Retention Completed
                    </span>
                ) : isPhaseClosed || retentionLocked ? (
                    <span className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-amber-100 text-amber-800 font-bold text-sm">
                        <Lock size={16} /> Retention Phase Closed
                    </span>
                ) : (
                    <span className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-blue-100 text-blue-800 font-bold text-sm">
                        Draft Open ({displaySlotsLeft} slot{displaySlotsLeft === 1 ? '' : 's'} remaining)
                    </span>
                )}
            </header>

            {error && (
                <div className="p-4 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-sm flex items-center gap-2">
                    <AlertTriangle size={18} className="shrink-0" />
                    <span>{error}</span>
                </div>
            )}
            {successMsg && (
                <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-sm flex items-center gap-2">
                    <CheckCircle2 size={18} className="shrink-0" />
                    <span>{successMsg}</span>
                </div>
            )}

            {retentionSubmitted && (
                <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-sm flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-semibold">
                        <Lock size={16} className="text-emerald-700 shrink-0" />
                        <span>
                            Final retention decision locked for <strong>{teamCode}</strong>. Retained squad, purse, and RTM allocation are permanently finalized.
                        </span>
                    </div>
                    {retentionSubmittedAt && (
                        <span className="text-xs font-medium text-emerald-700 tabular-nums">
                            Submitted {new Date(retentionSubmittedAt).toLocaleString()}
                        </span>
                    )}
                </div>
            )}

            {!retentionSubmitted && isPhaseClosed && (
                <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 text-sm flex items-center gap-2">
                    <Lock size={16} className="text-amber-700 shrink-0" />
                    <span>
                        Retention submission is closed for this season. Final retention edits are no longer permitted.
                    </span>
                </div>
            )}

            {!isReadOnly && (
                <div className="p-4 rounded-2xl bg-blue-50/70 border border-blue-200 text-blue-900 text-sm flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <p className="font-bold">Draft Selection Mode</p>
                        <p className="text-xs text-blue-800 mt-0.5">
                            Selecting or reordering players only updates your local draft preview. Nothing is saved or locked until you click <strong>Review &amp; Retain</strong> and confirm.
                            {isLegacyPartial && ' (Existing pre-upgrade draft preloaded for final confirmation.)'}
                        </p>
                    </div>
                    {isPhaseActive && (
                        <button
                            type="button"
                            onClick={handleOpenConfirm}
                            disabled={submitting || !draftSummary?.isValid}
                            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white font-bold text-sm shadow-sm transition-colors"
                        >
                            <CheckCircle2 size={16} />
                            Review &amp; Retain
                        </button>
                    )}
                </div>
            )}

            {/* Summary Metrics */}
            <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
                <div className="bg-white rounded-2xl p-4 border border-gray-100 shadow-sm">
                    <p className="text-xs font-bold text-gray-400 uppercase">
                        {retentionSubmitted ? 'Retained Players' : 'Draft Selected'}
                    </p>
                    <p className="text-2xl font-black text-gray-900 tabular-nums">{displayCount} / {maxRetentions}</p>
                </div>
                <div className="bg-white rounded-2xl p-4 border border-gray-100 shadow-sm">
                    <p className="text-xs font-bold text-gray-400 uppercase">Slots Left</p>
                    <p className="text-2xl font-black text-blue-600 tabular-nums">{displaySlotsLeft}</p>
                </div>
                <div className="bg-white rounded-2xl p-4 border border-gray-100 shadow-sm">
                    <p className="text-xs font-bold text-gray-400 uppercase">
                        {retentionSubmitted ? 'Retention Spend' : 'Estimated Cost'}
                    </p>
                    <p className="text-2xl font-black text-gray-900 tabular-nums">₹{displayCost} Cr</p>
                </div>
                <div className="bg-white rounded-2xl p-4 border border-gray-100 shadow-sm">
                    <p className="text-xs font-bold text-gray-400 uppercase">
                        {retentionSubmitted ? 'Final Purse Left' : 'Projected Purse'}
                    </p>
                    <p className={`text-2xl font-black tabular-nums ${displayPurseLeft < 0 ? 'text-red-600' : 'text-emerald-600'}`}>
                        ₹{displayPurseLeft} Cr
                    </p>
                </div>
                <div className="bg-white rounded-2xl p-4 border border-gray-100 shadow-sm">
                    <p className="text-xs font-bold text-gray-400 uppercase flex items-center gap-1">
                        <Sparkles size={12} className="text-amber-500" /> {retentionSubmitted ? 'RTM Cards' : 'Projected RTM'}
                    </p>
                    <p className="text-2xl font-black text-amber-600 tabular-nums">{displayRtm}</p>
                </div>
            </div>

            {/* Draft Validation Errors */}
            {!isReadOnly && draftSummary && (!draftSummary.isValid) && (
                <div className="p-3.5 rounded-2xl bg-red-50 border border-red-200 text-red-800 text-xs font-medium space-y-1">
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

            {/* Selected Draft / Final Retained Players */}
            <section className="bg-white rounded-3xl p-6 border border-gray-100 shadow-sm space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <h2 className="text-lg font-black text-gray-900">
                            {retentionSubmitted ? 'Final Retained Squad' : 'Your Retention Selection (Draft)'}
                        </h2>
                        {!isReadOnly && retentionConfig?.pricingMode === 'PREDEFINED_SLOTS' && activeItems.length > 1 && (
                            <p className="text-xs text-gray-500 mt-0.5">
                                Slot order determines predefined retention prices. Use the arrows to adjust slot order before reviewing.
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
                            <RotateCcw size={13} /> Clear Selection
                        </button>
                    )}
                </div>

                {activeItems.length === 0 ? (
                    <div className="p-5 rounded-2xl bg-gray-50 border border-dashed border-gray-200 text-sm text-gray-600 flex flex-wrap items-center justify-between gap-3">
                        <span>
                            {retentionSubmitted
                                ? 'No players were retained. All unused retention slots were converted into RTM cards.'
                                : 'No players currently selected. You may select eligible players below, or submit 0 retentions to enter the auction with full purse and maximum RTM cards.'}
                        </span>
                        {!isReadOnly && isPhaseActive && (
                            <button
                                type="button"
                                onClick={handleOpenConfirm}
                                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold"
                            >
                                Review &amp; Submit (0 Players)
                            </button>
                        )}
                    </div>
                ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                        {activeItems.map((item, idx) => (
                            <div
                                key={item.player._id}
                                className={`p-4 rounded-2xl border flex items-center justify-between gap-3 ${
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
                                            {retentionSubmitted ? `Retained • Slot #${item.order}` : `Selected • Slot #${item.order}`}
                                        </span>
                                        {item.player.isOverseas && (
                                            <span className="inline-flex items-center gap-0.5 text-[10px] font-bold text-amber-700 bg-amber-100 px-1.5 py-0.5 rounded-full">
                                                <Plane size={10} /> OS
                                            </span>
                                        )}
                                    </div>
                                    <h3 className="font-bold text-gray-900 mt-1 truncate">{item.player.name}</h3>
                                    <p className="text-xs text-gray-600">
                                        {item.player.role} •{' '}
                                        {item.price != null ? (
                                            <strong className="text-gray-900">₹{item.price} Cr</strong>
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
                                                    <ArrowUp size={14} />
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => handleMoveSlot(idx, 1)}
                                                    disabled={idx === activeItems.length - 1 || submitting}
                                                    className="p-1.5 rounded-lg bg-white border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-35"
                                                    title="Move to later slot"
                                                >
                                                    <ArrowDown size={14} />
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
                                            <Minus size={14} />
                                        </button>
                                    </div>
                                )}
                            </div>
                        ))}
                    </div>
                )}
            </section>

            {/* Eligible Former Players */}
            <section className="bg-white rounded-3xl p-6 border border-gray-100 shadow-sm space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-lg font-black text-gray-900">Eligible Former Squad Players</h2>
                    {!isReadOnly && isPhaseActive && (
                        <button
                            type="button"
                            onClick={handleOpenConfirm}
                            disabled={submitting || !draftSummary?.isValid}
                            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 text-white font-bold text-xs shadow-sm"
                        >
                            <CheckCircle2 size={15} /> Review &amp; Retain ({displayCount}/{maxRetentions})
                        </button>
                    )}
                </div>

                {eligiblePlayers.length === 0 ? (
                    <p className="text-sm text-gray-500">No eligible former players found for {teamCode}.</p>
                ) : (
                    <div className="overflow-x-auto">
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
                                        <tr
                                            key={sid}
                                            className={`hover:bg-gray-50 ${isSelectedDraft ? 'bg-blue-50/40' : ''}`}
                                        >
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
                                            <td className="py-3 px-3 text-right text-gray-600 tabular-nums">
                                                {p.formerSoldPrice != null ? `₹${p.formerSoldPrice} Cr` : '—'}
                                            </td>
                                            <td className="py-3 px-3 text-right font-bold text-blue-700 tabular-nums">
                                                {slotPriceError ? (
                                                    <span className="text-xs font-medium text-red-500">{slotPriceError}</span>
                                                ) : slotPriceDisplay != null ? (
                                                    `₹${slotPriceDisplay} Cr`
                                                ) : (
                                                    '—'
                                                )}
                                            </td>
                                            <td className="py-3 pl-3 text-right">
                                                {retentionSubmitted ? (
                                                    finalizedEntry ? (
                                                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-700 text-xs font-bold">
                                                            <Lock size={12} /> Retained (#{finalizedEntry.order})
                                                        </span>
                                                    ) : (
                                                        <span className="text-xs font-medium text-gray-400">Released to Auction</span>
                                                    )
                                                ) : isPhaseClosed ? (
                                                    <span className="text-xs font-medium text-gray-400">Closed</span>
                                                ) : isSelectedDraft ? (
                                                    <button
                                                        type="button"
                                                        onClick={() => handleToggleDraftPlayer(sid)}
                                                        disabled={submitting}
                                                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-red-100 hover:bg-red-200 text-red-700 font-bold text-xs"
                                                    >
                                                        <Minus size={13} /> Selected (#{draftIndex + 1})
                                                    </button>
                                                ) : (
                                                    <button
                                                        type="button"
                                                        disabled={cannotSelect}
                                                        onClick={() => handleToggleDraftPlayer(sid)}
                                                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white font-bold text-xs"
                                                    >
                                                        <Plus size={14} /> Select
                                                    </button>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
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
                        <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-semibold leading-relaxed">
                            This is your final retention decision. Once confirmed, you cannot add, remove or replace retained players.
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                                <span className="text-slate-500 block">Selected</span>
                                <strong className="text-slate-900 text-sm tabular-nums">
                                    {draftSummary.selectedCount} / {draftSummary.maxRetentions}
                                </strong>
                            </div>
                            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                                <span className="text-slate-500 block">Retention Spend</span>
                                <strong className="text-slate-900 text-sm tabular-nums">₹{draftSummary.totalCost} Cr</strong>
                            </div>
                            <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200">
                                <span className="text-emerald-700 block">Final Purse</span>
                                <strong className="text-emerald-800 text-sm tabular-nums">₹{draftSummary.remainingPurse} Cr</strong>
                            </div>
                            <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200">
                                <span className="text-amber-700 block">Total RTM Cards</span>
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
                                            <strong className="text-slate-900 tabular-nums">₹{item.price} Cr</strong>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>

                        {draftSummary.releasedPlayers.length > 0 && draftSummary.items.length > 0 && (
                            <p className="text-xs text-slate-500">
                                Releasing {draftSummary.releasedPlayers.length} unselected eligible player(s) to the auction pool (eligible for RTM where applicable).
                            </p>
                        )}
                    </div>
                )}
            </ConfirmDialog>
        </div>
    );
};

export default RetentionPage;
