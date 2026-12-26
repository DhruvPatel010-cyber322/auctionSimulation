import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    X,
    Search,
    ArrowLeftRight,
    AlertTriangle,
    ShieldAlert,
    CheckCircle2,
    Loader2,
    CalendarClock,
    Plane
} from 'lucide-react';
import StatusBadge from './StatusBadge';
import ConfirmDialog from './ConfirmDialog';
import {
    getReplacementCandidates,
    previewPlayerReplacement,
    executePlayerReplacement
} from '../../services/api';
import { toCr } from '../../utils/formatCurrency';

const ROLE_OPTIONS = ['ALL', 'Batsman', 'Bowler', 'All-Rounder', 'Wicket Keeper'];
const ORIGIN_OPTIONS = [
    { value: 'ALL', label: 'All Origins' },
    { value: 'INDIAN', label: 'Indian' },
    { value: 'OVERSEAS', label: 'Overseas' }
];

function createOperationId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return `repl-${crypto.randomUUID()}`;
    }
    return `repl-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

const ReplacePlayerModal = ({
    open,
    tournamentName,
    season,
    team,
    outgoingPlayer,
    onClose,
    onSuccess
}) => {
    const seasonId = season?._id || season?.id || null;
    const tournamentId = season?.tournamentId || null;
    const teamCode = team ? String(team.code || team.id || '').toUpperCase() : '';

    const [candidates, setCandidates] = useState([]);
    const [loadingCandidates, setLoadingCandidates] = useState(false);
    const [candidateError, setCandidateError] = useState('');

    const [search, setSearch] = useState('');
    const [roleFilter, setRoleFilter] = useState('ALL');
    const [originFilter, setOriginFilter] = useState('ALL');

    const [selectedIncomingId, setSelectedIncomingId] = useState('');
    const [reason, setReason] = useState('');

    const [preview, setPreview] = useState(null);
    const [previewLoading, setPreviewLoading] = useState(false);
    const [previewError, setPreviewError] = useState('');

    const [confirmOpen, setConfirmOpen] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [submitError, setSubmitError] = useState('');
    const operationIdRef = useRef(createOperationId());

    const loadCandidates = useCallback(async () => {
        if (!open || !seasonId || !teamCode) return;
        setLoadingCandidates(true);
        setCandidateError('');
        try {
            const res = await getReplacementCandidates(seasonId, teamCode, {
                search,
                role: roleFilter,
                origin: originFilter
            });
            setCandidates(Array.isArray(res?.players) ? res.players : []);
        } catch (err) {
            setCandidateError(err?.response?.data?.message || err?.message || 'Failed to load eligible replacement pool.');
        } finally {
            setLoadingCandidates(false);
        }
    }, [open, seasonId, teamCode, search, roleFilter, originFilter]);

    useEffect(() => {
        if (!open) return;
        setSelectedIncomingId('');
        setReason('');
        setPreview(null);
        setPreviewError('');
        setSubmitError('');
        setSearch('');
        setRoleFilter('ALL');
        setOriginFilter('ALL');
        setConfirmOpen(false);
        operationIdRef.current = createOperationId();
    }, [open, teamCode, outgoingPlayer?._id]);

    useEffect(() => {
        if (!open) return;
        const timer = setTimeout(() => {
            loadCandidates();
        }, 180);
        return () => clearTimeout(timer);
    }, [open, loadCandidates]);

    useEffect(() => {
        if (!open || !seasonId || !teamCode || !outgoingPlayer?._id || !selectedIncomingId) {
            setPreview(null);
            setPreviewError('');
            return;
        }
        let cancelled = false;
        const runPreview = async () => {
            setPreviewLoading(true);
            setPreviewError('');
            try {
                const res = await previewPlayerReplacement(seasonId, teamCode, {
                    tournamentId,
                    outgoingPlayerId: outgoingPlayer._id,
                    incomingPlayerId: selectedIncomingId
                });
                if (!cancelled) {
                    setPreview(res?.preview || null);
                }
            } catch (err) {
                if (!cancelled) {
                    setPreview(null);
                    setPreviewError(err?.response?.data?.message || err?.message || 'Replacement preview failed.');
                }
            } finally {
                if (!cancelled) setPreviewLoading(false);
            }
        };
        runPreview();
        return () => { cancelled = true; };
    }, [open, seasonId, tournamentId, teamCode, outgoingPlayer?._id, selectedIncomingId]);

    const selectedCandidate = useMemo(
        () => candidates.find((c) => String(c._id) === String(selectedIncomingId)) || null,
        [candidates, selectedIncomingId]
    );

    if (!open || !team || !outgoingPlayer) return null;

    const trimmedReason = reason.trim();
    const canReviewConfirm =
        Boolean(selectedIncomingId) &&
        trimmedReason.length >= 3 &&
        Boolean(preview) &&
        preview.canProceed &&
        !previewLoading &&
        !submitting;

    const handleConfirmExecute = async () => {
        if (!canReviewConfirm) return;
        setSubmitting(true);
        setSubmitError('');
        try {
            const res = await executePlayerReplacement(seasonId, teamCode, {
                tournamentId,
                outgoingPlayerId: outgoingPlayer._id,
                incomingPlayerId: selectedIncomingId,
                reason: trimmedReason,
                operationId: operationIdRef.current,
                expectedResetGeneration: preview?.resetGeneration ?? undefined
            });
            setConfirmOpen(false);
            onSuccess?.(res);
        } catch (err) {
            const msg = err?.response?.data?.message || err?.message || 'Failed to execute player replacement.';
            setSubmitError(msg);
            setConfirmOpen(false);
        } finally {
            setSubmitting(false);
        }
    };

    const seasonLabel = season?.seasonName || `Season ${season?.seasonNumber ?? season?.season ?? 1}`;

    return (
        <>
            <div className="fixed inset-0 z-[70] flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-xs">
                <div
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="replace-player-title"
                    className="w-full max-w-3xl max-h-[92vh] bg-white rounded-xl border border-[#E2E8F0] shadow-2xl flex flex-col overflow-hidden"
                >
                    {/* Header */}
                    <div className="flex items-start justify-between gap-3 px-4 sm:px-6 py-4 border-b border-[#E2E8F0] bg-[#F8FAFC]">
                        <div className="min-w-0">
                            <h3 id="replace-player-title" className="text-base sm:text-lg font-semibold text-[#111827] flex items-center gap-2">
                                <ArrowLeftRight size={18} className="text-[#059669] shrink-0" />
                                <span>Replace Player</span>
                            </h3>
                            <p className="text-xs text-[#64748B] mt-0.5 truncate">
                                {tournamentName ? `${tournamentName} · ` : ''}{seasonLabel} · {team.name} ({teamCode})
                            </p>
                        </div>
                        <button
                            type="button"
                            onClick={onClose}
                            disabled={submitting}
                            className="p-1.5 rounded-lg text-[#64748B] hover:text-[#111827] hover:bg-[#E2E8F0]/60"
                            aria-label="Close replace player modal"
                        >
                            <X size={18} />
                        </button>
                    </div>

                    {/* Body */}
                    <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">
                        {/* Outgoing Player Card */}
                        <div className="p-3.5 rounded-lg bg-red-50/60 border border-red-200 flex flex-wrap items-center justify-between gap-2">
                            <div>
                                <p className="text-[11px] font-semibold uppercase tracking-wider text-red-700">Outgoing Player</p>
                                <p className="text-sm font-semibold text-[#111827] mt-0.5">{outgoingPlayer.name}</p>
                                <p className="text-xs text-[#64748B]">
                                    {outgoingPlayer.role || 'Player'} · {outgoingPlayer.country || (outgoingPlayer.isOverseas ? 'Overseas' : 'India')}
                                    {outgoingPlayer.soldPrice != null && Number(outgoingPlayer.soldPrice) >= 0
                                        ? ` · Original Price: ₹${toCr(outgoingPlayer.soldPrice)} Cr`
                                        : ''}
                                </p>
                            </div>
                            <StatusBadge label="Will Become REPLACED" variant="red" />
                        </div>

                        {/* Incoming Player Pool Filters */}
                        <div className="space-y-3">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                <label className="text-xs font-semibold text-[#111827]">
                                    Select Incoming Replacement (AVAILABLE / UNSOLD only)
                                </label>
                                <span className="text-[11px] text-[#64748B]">
                                    {candidates.length} eligible
                                </span>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                <div className="relative">
                                    <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-[#64748B]" />
                                    <input
                                        type="text"
                                        value={search}
                                        onChange={(e) => setSearch(e.target.value)}
                                        placeholder="Search player name..."
                                        className="w-full pl-8 pr-3 py-2 text-xs rounded-lg border border-[#E2E8F0] focus:outline-none focus:ring-2 focus:ring-[#059669]/30"
                                    />
                                </div>
                                <select
                                    value={roleFilter}
                                    onChange={(e) => setRoleFilter(e.target.value)}
                                    className="px-3 py-2 text-xs rounded-lg border border-[#E2E8F0] bg-white text-[#111827]"
                                >
                                    {ROLE_OPTIONS.map((r) => (
                                        <option key={r} value={r}>{r === 'ALL' ? 'All Roles' : r}</option>
                                    ))}
                                </select>
                                <select
                                    value={originFilter}
                                    onChange={(e) => setOriginFilter(e.target.value)}
                                    className="px-3 py-2 text-xs rounded-lg border border-[#E2E8F0] bg-white text-[#111827]"
                                >
                                    {ORIGIN_OPTIONS.map((o) => (
                                        <option key={o.value} value={o.value}>{o.label}</option>
                                    ))}
                                </select>
                            </div>

                            {candidateError && (
                                <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
                                    <AlertTriangle size={14} className="shrink-0" />
                                    <span>{candidateError}</span>
                                </div>
                            )}

                            <div className="border border-[#E2E8F0] rounded-lg max-h-56 overflow-y-auto divide-y divide-[#E2E8F0]">
                                {loadingCandidates ? (
                                    <div className="py-8 flex items-center justify-center gap-2 text-xs text-[#64748B]">
                                        <Loader2 size={14} className="animate-spin" /> Loading eligible players...
                                    </div>
                                ) : candidates.length === 0 ? (
                                    <div className="py-8 text-center text-xs text-[#64748B]">
                                        No eligible AVAILABLE or UNSOLD players match your filters.
                                    </div>
                                ) : (
                                    candidates.map((p) => {
                                        const isSelected = String(p._id) === String(selectedIncomingId);
                                        return (
                                            <button
                                                key={p._id}
                                                type="button"
                                                onClick={() => {
                                                    setSelectedIncomingId(String(p._id));
                                                    setSubmitError('');
                                                }}
                                                className={`w-full text-left px-3.5 py-2.5 flex items-center justify-between gap-3 transition-colors ${
                                                    isSelected
                                                        ? 'bg-emerald-50 ring-1 ring-inset ring-[#059669]/40'
                                                        : 'hover:bg-[#F8FAFC]'
                                                }`}
                                            >
                                                <div className="min-w-0">
                                                    <div className="text-xs font-semibold text-[#111827] flex items-center gap-1.5">
                                                        <span className="truncate">{p.name}</span>
                                                        {p.isOverseas && <Plane size={11} className="text-blue-600 shrink-0" />}
                                                    </div>
                                                    <p className="text-[11px] text-[#64748B] mt-0.5">
                                                        {p.role || '—'} · {p.country || p.origin}
                                                        {p.currentSeasonPoints > 0 ? ` · ${p.currentSeasonPoints} pre-join IPL pts` : ''}
                                                    </p>
                                                </div>
                                                <div className="flex items-center gap-2 shrink-0">
                                                    <StatusBadge
                                                        label={p.status}
                                                        variant={p.status === 'UNSOLD' ? 'gold' : 'green'}
                                                    />
                                                    {isSelected && <CheckCircle2 size={15} className="text-[#059669]" />}
                                                </div>
                                            </button>
                                        );
                                    })
                                )}
                            </div>
                        </div>

                        {/* Reason */}
                        <div className="space-y-1.5">
                            <label htmlFor="replacement-reason" className="text-xs font-semibold text-[#111827]">
                                Replacement Reason <span className="text-red-600">*</span>
                            </label>
                            <textarea
                                id="replacement-reason"
                                rows={2}
                                maxLength={500}
                                value={reason}
                                onChange={(e) => setReason(e.target.value)}
                                placeholder="e.g., Season-ending injury confirmed before Week 4"
                                className="w-full px-3 py-2 text-xs rounded-lg border border-[#E2E8F0] focus:outline-none focus:ring-2 focus:ring-[#059669]/30 resize-none"
                            />
                            <p className="text-[11px] text-[#64748B]">
                                Minimum 3 characters. Recorded permanently in team &amp; season audit history.
                            </p>
                        </div>

                        {/* Live Preview */}
                        {previewLoading && (
                            <div className="p-4 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] flex items-center gap-2 text-xs text-[#64748B]">
                                <Loader2 size={14} className="animate-spin" /> Calculating limits, purse &amp; historical points impact...
                            </div>
                        )}

                        {previewError && (
                            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-start gap-2">
                                <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                                <span>{previewError}</span>
                            </div>
                        )}

                        {preview && (
                            <div className="p-4 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] space-y-3">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <h4 className="text-xs font-semibold text-[#111827] flex items-center gap-1.5">
                                        <CalendarClock size={14} className="text-[#059669]" />
                                        Impact Preview
                                    </h4>
                                    <StatusBadge
                                        label={
                                            preview.effectiveMode === 'NEXT_WEEK'
                                                ? `Scheduled · Week ${preview.effectiveWeek}`
                                                : `Immediate · Week ${preview.effectiveWeek}`
                                        }
                                        variant={preview.effectiveMode === 'NEXT_WEEK' ? 'gold' : 'green'}
                                    />
                                </div>

                                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                                    <div className="p-2.5 rounded-lg bg-white border border-[#E2E8F0]">
                                        <p className="text-[10px] text-[#64748B]">Purse Impact</p>
                                        <p className="font-semibold text-[#059669] tabular-nums mt-0.5">₹0 Cr</p>
                                        <p className="text-[10px] text-[#64748B] tabular-nums">
                                            Remains ₹{toCr(preview.projectedPurse)} Cr
                                        </p>
                                    </div>
                                    <div className="p-2.5 rounded-lg bg-white border border-[#E2E8F0]">
                                        <p className="text-[10px] text-[#64748B]">Squad Size</p>
                                        <p className="font-semibold text-[#111827] tabular-nums mt-0.5">
                                            {preview.squadPreview.current} → {preview.squadPreview.projected} / {preview.squadPreview.max}
                                        </p>
                                    </div>
                                    <div className="p-2.5 rounded-lg bg-white border border-[#E2E8F0]">
                                        <p className="text-[10px] text-[#64748B]">Overseas</p>
                                        <p className={`font-semibold tabular-nums mt-0.5 ${
                                            preview.overseasPreview.projected > preview.overseasPreview.max
                                                ? 'text-red-600'
                                                : 'text-[#111827]'
                                        }`}>
                                            {preview.overseasPreview.current} → {preview.overseasPreview.projected} / {preview.overseasPreview.max}
                                        </p>
                                    </div>
                                    <div className="p-2.5 rounded-lg bg-white border border-[#E2E8F0]">
                                        <p className="text-[10px] text-[#64748B]">Preserved Pts</p>
                                        <p className="font-semibold text-[#059669] tabular-nums mt-0.5">
                                            {preview.historicalContributionPreserved?.total ?? 0} pts
                                        </p>
                                        {preview.incomingPreJoinPoints > 0 && (
                                            <p className="text-[10px] text-amber-700 tabular-nums">
                                                Excl. {preview.incomingPreJoinPoints} pre-join
                                            </p>
                                        )}
                                    </div>
                                </div>

                                {preview.blockers?.length > 0 && (
                                    <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 space-y-1">
                                        {preview.blockers.map((b, i) => (
                                            <p key={i} className="text-xs text-red-700 flex items-start gap-1.5">
                                                <ShieldAlert size={13} className="shrink-0 mt-0.5" />
                                                <span>{b}</span>
                                            </p>
                                        ))}
                                    </div>
                                )}

                                {preview.warnings?.length > 0 && (
                                    <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 space-y-1">
                                        {preview.warnings.map((w, i) => (
                                            <p key={i} className="text-xs text-amber-900 flex items-start gap-1.5">
                                                <AlertTriangle size={13} className="text-amber-600 shrink-0 mt-0.5" />
                                                <span>{w}</span>
                                            </p>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}

                        {submitError && (
                            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-start gap-2">
                                <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                                <span>{submitError}</span>
                            </div>
                        )}
                    </div>

                    {/* Footer */}
                    <div className="px-4 sm:px-6 py-3.5 border-t border-[#E2E8F0] bg-[#F8FAFC] flex flex-wrap items-center justify-end gap-2">
                        <button
                            type="button"
                            onClick={onClose}
                            disabled={submitting}
                            className="px-4 py-2 rounded-lg border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-xs font-medium text-[#111827]"
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            disabled={!canReviewConfirm}
                            onClick={() => setConfirmOpen(true)}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] disabled:opacity-40 text-white text-xs font-medium"
                        >
                            <ArrowLeftRight size={13} /> Review &amp; Replace
                        </button>
                    </div>
                </div>
            </div>

            <ConfirmDialog
                open={confirmOpen}
                title={
                    preview?.effectiveMode === 'NEXT_WEEK'
                        ? `Schedule Replacement for Week ${preview.effectiveWeek}?`
                        : 'Confirm Player Replacement?'
                }
                description={
                    `Replace ${outgoingPlayer.name} with ${selectedCandidate?.name || 'selected player'} for ${team.name} (${teamCode}). ` +
                    `Purse impact is ₹0 Cr. Historical points earned by ${outgoingPlayer.name} (${preview?.historicalContributionPreserved?.total ?? 0} pts) are strictly preserved` +
                    `${preview?.incomingPreJoinPoints > 0 ? ` and ${preview.incomingPreJoinPoints} pre-join IPL points for ${selectedCandidate?.name} will be excluded.` : '.'}`
                }
                confirmLabel={preview?.effectiveMode === 'NEXT_WEEK' ? 'Schedule Replacement' : 'Confirm Replacement'}
                variant={preview?.effectiveMode === 'NEXT_WEEK' ? 'gold' : 'green'}
                loading={submitting}
                onConfirm={handleConfirmExecute}
                onCancel={() => setConfirmOpen(false)}
            />
        </>
    );
};

export default ReplacePlayerModal;
