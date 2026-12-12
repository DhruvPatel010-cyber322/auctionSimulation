import React, { useState, useEffect } from 'react';
import { X, Save, AlertCircle, Calendar, Link2 } from 'lucide-react';
import { updateAdminSeasonMetadata } from '../services/api';
import { formatDateTimeInput } from '../utils/seasonStatus';

const EditTournamentModal = ({
    tournament,
    parentTournament = null,
    siblingSeasons = [],
    allTournaments = [],
    onClose,
    onSaved
}) => {
    const seasonNumberVal = tournament?.seasonNumber ?? tournament?.season ?? 1;
    const [seasonName, setSeasonName] = useState(tournament?.seasonName || '');
    const [seasonYear, setSeasonYear] = useState(tournament?.seasonYear ? String(tournament.seasonYear) : '');
    const [seasonNumber, setSeasonNumber] = useState(String(seasonNumberVal));
    const [description, setDescription] = useState(tournament?.description || '');
    const [selectionMode, setSelectionMode] = useState(tournament?.selectionMode || 'USER_CHOICE');
    const [previousSeasonId, setPreviousSeasonId] = useState(
        tournament?.previousSeasonId ? String(tournament.previousSeasonId) : ''
    );
    const [nextSeasonId, setNextSeasonId] = useState(
        tournament?.nextSeasonId ? String(tournament.nextSeasonId) : ''
    );
    const [schedules, setSchedules] = useState({
        retentionStartAt: formatDateTimeInput(tournament?.schedules?.retentionStartAt),
        retentionEndAt: formatDateTimeInput(tournament?.schedules?.retentionEndAt),
        auctionStartAt: formatDateTimeInput(tournament?.schedules?.auctionStartAt),
        auctionEndAt: formatDateTimeInput(tournament?.schedules?.auctionEndAt),
        tournamentStartAt: formatDateTimeInput(tournament?.schedules?.tournamentStartAt),
        tournamentEndAt: formatDateTimeInput(tournament?.schedules?.tournamentEndAt)
    });
    const [reason, setReason] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        if (!tournament) return;
        const sNum = tournament.seasonNumber ?? tournament.season ?? 1;
        setSeasonName(tournament.seasonName || `Season ${sNum}`);
        setSeasonYear(tournament.seasonYear ? String(tournament.seasonYear) : '');
        setSeasonNumber(String(sNum));
        setDescription(tournament.description || '');
        setSelectionMode(tournament.selectionMode || 'USER_CHOICE');
        setPreviousSeasonId(tournament.previousSeasonId ? String(tournament.previousSeasonId) : '');
        setNextSeasonId(tournament.nextSeasonId ? String(tournament.nextSeasonId) : '');
        setSchedules({
            retentionStartAt: formatDateTimeInput(tournament.schedules?.retentionStartAt),
            retentionEndAt: formatDateTimeInput(tournament.schedules?.retentionEndAt),
            auctionStartAt: formatDateTimeInput(tournament.schedules?.auctionStartAt),
            auctionEndAt: formatDateTimeInput(tournament.schedules?.auctionEndAt),
            tournamentStartAt: formatDateTimeInput(tournament.schedules?.tournamentStartAt),
            tournamentEndAt: formatDateTimeInput(tournament.schedules?.tournamentEndAt)
        });
        setError('');
    }, [tournament]);

    if (!tournament) return null;

    const isOpen = (tournament.status || 'OPEN') === 'OPEN';
    const canChangeSeasonNumber =
        isOpen &&
        (tournament.seasonPhase || 'NOT_STARTED') === 'NOT_STARTED' &&
        !tournament.isDefaultLegacy;
    const isClosedOrArchived = tournament.status === 'CLOSED' || tournament.status === 'ARCHIVED';

    const resolvedSiblings = (siblingSeasons.length > 0 ? siblingSeasons : allTournaments).filter(
        (s) => String(s._id) !== String(tournament._id)
    );

    const handleSubmit = async (e) => {
        e.preventDefault();
        setError('');
        if (!seasonName.trim()) {
            return setError('Season name is required.');
        }

        setSaving(true);
        try {
            const payload = {
                seasonName: seasonName.trim(),
                seasonYear: seasonYear ? Number(seasonYear) : null,
                description: description.trim(),
                selectionMode,
                previousSeasonId: previousSeasonId || null,
                nextSeasonId: nextSeasonId || null,
                schedules: Object.fromEntries(
                    Object.entries(schedules).map(([k, v]) => [k, v ? new Date(v).toISOString() : null])
                ),
                reason: reason.trim() || 'Admin edited season details'
            };

            if (canChangeSeasonNumber) {
                payload.seasonNumber = Number(seasonNumber);
            }
            if (isClosedOrArchived) {
                payload.adminOverride = true;
            }

            const res = await updateAdminSeasonMetadata(tournament._id, payload);
            onSaved?.(res.season || res.tournament);
            onClose();
        } catch (err) {
            setError(err.response?.data?.message || err.message || 'Failed to update season.');
        } finally {
            setSaving(false);
        }
    };

    const parentName = parentTournament?.name || tournament.parentTournamentName || 'Parent Tournament';
    const inputClass =
        'w-full bg-white border border-[#E2E8F0] rounded-lg px-3 py-2 text-sm text-[#111827] placeholder-[#94A3B8] focus:outline-none focus:border-[#059669] disabled:bg-slate-50 disabled:text-[#64748B]';
    const labelClass = 'block text-xs font-medium text-[#64748B] mb-1';

    return (
        <div
            className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4 overflow-y-auto"
            role="dialog"
            aria-modal="true"
        >
            <div className="bg-white border border-[#E2E8F0] rounded-xl max-w-2xl w-full p-6 shadow-xl my-8">
                <div className="flex items-start justify-between border-b border-[#E2E8F0] pb-4 mb-5">
                    <div>
                        <h3 className="text-base font-semibold text-[#111827]">Edit Season ({parentName})</h3>
                        <p className="text-xs text-[#64748B] mt-0.5">
                            Lifecycle: {tournament.status} · Phase: {tournament.seasonPhase || 'NOT_STARTED'}
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        className="p-1.5 rounded-lg text-[#64748B] hover:text-[#111827] hover:bg-[#F8FAFC] transition-colors"
                        aria-label="Close modal"
                    >
                        <X size={18} />
                    </button>
                </div>

                {error && (
                    <div className="mb-4 p-3 rounded-lg bg-red-50 border border-red-200 text-[#DC2626] text-xs font-medium flex items-center gap-2">
                        <AlertCircle size={15} />
                        <span>{error}</span>
                    </div>
                )}

                <form onSubmit={handleSubmit} className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                        <div className="sm:col-span-2">
                            <label className={labelClass}>Season Name *</label>
                            <input
                                type="text"
                                value={seasonName}
                                onChange={(e) => setSeasonName(e.target.value)}
                                placeholder="e.g. Season 2"
                                className={inputClass}
                                required
                            />
                        </div>
                        <div>
                            <label className={labelClass}>Season Year</label>
                            <input
                                type="number"
                                min="2000"
                                max="2100"
                                value={seasonYear}
                                onChange={(e) => setSeasonYear(e.target.value)}
                                placeholder="2026"
                                className={`${inputClass} tabular-nums`}
                            />
                        </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                            <label className={labelClass}>
                                Season Number {!canChangeSeasonNumber && '(Locked)'}
                            </label>
                            <input
                                type="number"
                                min="1"
                                step="1"
                                value={seasonNumber}
                                disabled={!canChangeSeasonNumber}
                                onChange={(e) => setSeasonNumber(e.target.value)}
                                className={`${inputClass} tabular-nums`}
                            />
                        </div>
                        <div>
                            <label className={labelClass}>
                                Selection Mode {!isOpen && '(Locked)'}
                            </label>
                            <select
                                value={selectionMode}
                                disabled={!isOpen}
                                onChange={(e) => setSelectionMode(e.target.value)}
                                className={inputClass}
                            >
                                <option value="USER_CHOICE">USER_CHOICE</option>
                                <option value="ADMIN_ASSIGN">ADMIN_ASSIGN</option>
                            </select>
                        </div>
                    </div>

                    <div>
                        <label className={labelClass}>Description</label>
                        <textarea
                            rows={2}
                            value={description}
                            onChange={(e) => setDescription(e.target.value)}
                            placeholder="Season notes or edition summary..."
                            className={inputClass}
                        />
                    </div>

                    <div className="p-4 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] space-y-3">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-[#111827]">
                            <Link2 size={14} className="text-[#64748B]" /> Sibling Season Links
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                                <label className={labelClass}>Previous Season</label>
                                <select
                                    value={previousSeasonId}
                                    onChange={(e) => setPreviousSeasonId(e.target.value)}
                                    className={inputClass}
                                >
                                    <option value="">None</option>
                                    {resolvedSiblings
                                        .filter((s) => Number(s.seasonNumber ?? s.season ?? 1) < Number(seasonNumber))
                                        .map((s) => (
                                            <option key={s._id} value={s._id}>
                                                S{s.seasonNumber ?? s.season ?? 1} — {s.seasonName || `Season ${s.seasonNumber ?? s.season ?? 1}`}
                                            </option>
                                        ))}
                                </select>
                            </div>
                            <div>
                                <label className={labelClass}>Next Season</label>
                                <select
                                    value={nextSeasonId}
                                    onChange={(e) => setNextSeasonId(e.target.value)}
                                    className={inputClass}
                                >
                                    <option value="">None</option>
                                    {resolvedSiblings
                                        .filter((s) => Number(s.seasonNumber ?? s.season ?? 1) > Number(seasonNumber))
                                        .map((s) => (
                                            <option key={s._id} value={s._id}>
                                                S{s.seasonNumber ?? s.season ?? 1} — {s.seasonName || `Season ${s.seasonNumber ?? s.season ?? 1}`}
                                            </option>
                                        ))}
                                </select>
                            </div>
                        </div>
                    </div>

                    <div className="p-4 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] space-y-3">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-[#111827]">
                            <Calendar size={14} className="text-[#64748B]" /> Scheduled Dates (Optional)
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            {Number(seasonNumber) >= 2 && (
                                <>
                                    <div>
                                        <label className={labelClass}>Retention Start</label>
                                        <input
                                            type="datetime-local"
                                            value={schedules.retentionStartAt}
                                            onChange={(e) => setSchedules((s) => ({ ...s, retentionStartAt: e.target.value }))}
                                            className={inputClass}
                                        />
                                    </div>
                                    <div>
                                        <label className={labelClass}>Retention End</label>
                                        <input
                                            type="datetime-local"
                                            value={schedules.retentionEndAt}
                                            onChange={(e) => setSchedules((s) => ({ ...s, retentionEndAt: e.target.value }))}
                                            className={inputClass}
                                        />
                                    </div>
                                </>
                            )}
                            <div>
                                <label className={labelClass}>Auction Start</label>
                                <input
                                    type="datetime-local"
                                    value={schedules.auctionStartAt}
                                    onChange={(e) => setSchedules((s) => ({ ...s, auctionStartAt: e.target.value }))}
                                    className={inputClass}
                                />
                            </div>
                            <div>
                                <label className={labelClass}>Auction End</label>
                                <input
                                    type="datetime-local"
                                    value={schedules.auctionEndAt}
                                    onChange={(e) => setSchedules((s) => ({ ...s, auctionEndAt: e.target.value }))}
                                    className={inputClass}
                                />
                            </div>
                            <div>
                                <label className={labelClass}>Matches Start</label>
                                <input
                                    type="datetime-local"
                                    value={schedules.tournamentStartAt}
                                    onChange={(e) => setSchedules((s) => ({ ...s, tournamentStartAt: e.target.value }))}
                                    className={inputClass}
                                />
                            </div>
                            <div>
                                <label className={labelClass}>Matches End</label>
                                <input
                                    type="datetime-local"
                                    value={schedules.tournamentEndAt}
                                    onChange={(e) => setSchedules((s) => ({ ...s, tournamentEndAt: e.target.value }))}
                                    className={inputClass}
                                />
                            </div>
                        </div>
                    </div>

                    <div>
                        <label className={labelClass}>
                            Audit Reason {isClosedOrArchived && '(Required for closed season override)'}
                        </label>
                        <input
                            type="text"
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            placeholder="Reason for updating season settings..."
                            required={isClosedOrArchived}
                            className={inputClass}
                        />
                    </div>

                    <div className="flex justify-end gap-2.5 pt-3 border-t border-[#E2E8F0]">
                        <button
                            type="button"
                            onClick={onClose}
                            className="px-4 py-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#111827] text-sm font-medium"
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            disabled={saving}
                            className="px-4 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] disabled:opacity-50 text-white text-sm font-medium flex items-center gap-1.5"
                        >
                            <Save size={15} />
                            {saving ? 'Saving...' : 'Save Changes'}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
};

export default EditTournamentModal;
