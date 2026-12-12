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
        s => String(s._id) !== String(tournament._id)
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

    return (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
            <div className="bg-admin-card border border-white/10 rounded-2xl max-w-2xl w-full p-6 shadow-2xl my-8">
                <div className="flex items-center justify-between border-b border-white/[0.08] pb-4 mb-5">
                    <div>
                        <h3 className="text-lg font-bold text-white">Edit Season ({parentName})</h3>
                        <p className="text-xs text-slate-400 mt-0.5">
                            Lifecycle Status: <span className="font-semibold text-white">{tournament.status}</span> · Phase:{' '}
                            <span className="font-semibold text-amber-300">{tournament.seasonPhase || 'NOT_STARTED'}</span>
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white transition-colors"
                    >
                        <X size={18} />
                    </button>
                </div>

                {error && (
                    <div className="mb-4 p-3 rounded-xl bg-red-500/15 border border-red-500/30 text-red-200 text-xs font-bold flex items-center gap-2">
                        <AlertCircle size={16} />
                        <span>{error}</span>
                    </div>
                )}

                <form onSubmit={handleSubmit} className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                        <div className="sm:col-span-2">
                            <label className="block text-[11px] font-bold text-gray-400 uppercase mb-1">Season Name *</label>
                            <input
                                type="text"
                                value={seasonName}
                                onChange={(e) => setSeasonName(e.target.value)}
                                placeholder="e.g. Season 2 — IPL 2026 Mega Auction"
                                className="w-full bg-black/30 border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white font-semibold focus:outline-none focus:ring-2 focus:ring-blue-500/50"
                                required
                            />
                        </div>
                        <div>
                            <label className="block text-[11px] font-bold text-gray-400 uppercase mb-1">Season Year</label>
                            <input
                                type="number"
                                min="2000"
                                max="2100"
                                value={seasonYear}
                                onChange={(e) => setSeasonYear(e.target.value)}
                                placeholder="2026"
                                className="w-full bg-black/30 border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white font-semibold"
                            />
                        </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                            <label className="block text-[11px] font-bold text-gray-400 uppercase mb-1">
                                Season Number {!canChangeSeasonNumber && '(Locked)'}
                            </label>
                            <input
                                type="number"
                                min="1"
                                step="1"
                                value={seasonNumber}
                                disabled={!canChangeSeasonNumber}
                                onChange={(e) => setSeasonNumber(e.target.value)}
                                className="w-full bg-black/30 border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white font-semibold disabled:opacity-50"
                            />
                        </div>
                        <div>
                            <label className="block text-[11px] font-bold text-gray-400 uppercase mb-1">
                                Selection Mode {!isOpen && '(Locked)'}
                            </label>
                            <select
                                value={selectionMode}
                                disabled={!isOpen}
                                onChange={(e) => setSelectionMode(e.target.value)}
                                className="w-full bg-black/30 border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white font-semibold disabled:opacity-50"
                            >
                                <option value="USER_CHOICE" className="text-black">USER_CHOICE</option>
                                <option value="ADMIN_ASSIGN" className="text-black">ADMIN_ASSIGN</option>
                            </select>
                        </div>
                    </div>

                    <div>
                        <label className="block text-[11px] font-bold text-gray-400 uppercase mb-1">Description</label>
                        <textarea
                            rows={2}
                            value={description}
                            onChange={(e) => setDescription(e.target.value)}
                            placeholder="Season notes, rules, or edition summary..."
                            className="w-full bg-black/30 border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:ring-2 focus:ring-blue-500/50"
                        />
                    </div>

                    <div className="p-4 rounded-2xl bg-black/25 border border-white/10 space-y-3">
                        <div className="flex items-center gap-2 text-xs font-bold text-blue-300 uppercase tracking-wider">
                            <Link2 size={14} /> Sibling Season Links (Same Tournament Only)
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                                <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1">Previous Season</label>
                                <select
                                    value={previousSeasonId}
                                    onChange={(e) => setPreviousSeasonId(e.target.value)}
                                    className="w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
                                >
                                    <option value="" className="text-black">None</option>
                                    {resolvedSiblings
                                        .filter(s => Number(s.seasonNumber ?? s.season ?? 1) < Number(seasonNumber))
                                        .map(s => (
                                            <option key={s._id} value={s._id} className="text-black">
                                                S{s.seasonNumber ?? s.season ?? 1} — {s.seasonName || `Season ${s.seasonNumber ?? s.season ?? 1}`}
                                            </option>
                                        ))}
                                </select>
                            </div>
                            <div>
                                <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1">Next Season</label>
                                <select
                                    value={nextSeasonId}
                                    onChange={(e) => setNextSeasonId(e.target.value)}
                                    className="w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
                                >
                                    <option value="" className="text-black">None</option>
                                    {resolvedSiblings
                                        .filter(s => Number(s.seasonNumber ?? s.season ?? 1) > Number(seasonNumber))
                                        .map(s => (
                                            <option key={s._id} value={s._id} className="text-black">
                                                S{s.seasonNumber ?? s.season ?? 1} — {s.seasonName || `Season ${s.seasonNumber ?? s.season ?? 1}`}
                                            </option>
                                        ))}
                                </select>
                            </div>
                        </div>
                    </div>

                    <div className="p-4 rounded-2xl bg-black/25 border border-white/10 space-y-3">
                        <div className="flex items-center gap-2 text-xs font-bold text-amber-300 uppercase tracking-wider">
                            <Calendar size={14} /> Scheduled Dates (Optional)
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            {Number(seasonNumber) >= 2 && (
                                <>
                                    <div>
                                        <label className="block text-[10px] text-gray-400 uppercase mb-1">Retention Start</label>
                                        <input
                                            type="datetime-local"
                                            value={schedules.retentionStartAt}
                                            onChange={(e) => setSchedules(s => ({ ...s, retentionStartAt: e.target.value }))}
                                            className="w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-[10px] text-gray-400 uppercase mb-1">Retention End</label>
                                        <input
                                            type="datetime-local"
                                            value={schedules.retentionEndAt}
                                            onChange={(e) => setSchedules(s => ({ ...s, retentionEndAt: e.target.value }))}
                                            className="w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
                                        />
                                    </div>
                                </>
                            )}
                            <div>
                                <label className="block text-[10px] text-gray-400 uppercase mb-1">Auction Start</label>
                                <input
                                    type="datetime-local"
                                    value={schedules.auctionStartAt}
                                    onChange={(e) => setSchedules(s => ({ ...s, auctionStartAt: e.target.value }))}
                                    className="w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
                                />
                            </div>
                            <div>
                                <label className="block text-[10px] text-gray-400 uppercase mb-1">Auction End</label>
                                <input
                                    type="datetime-local"
                                    value={schedules.auctionEndAt}
                                    onChange={(e) => setSchedules(s => ({ ...s, auctionEndAt: e.target.value }))}
                                    className="w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
                                />
                            </div>
                            <div>
                                <label className="block text-[10px] text-gray-400 uppercase mb-1">Matches / Season Start</label>
                                <input
                                    type="datetime-local"
                                    value={schedules.tournamentStartAt}
                                    onChange={(e) => setSchedules(s => ({ ...s, tournamentStartAt: e.target.value }))}
                                    className="w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
                                />
                            </div>
                            <div>
                                <label className="block text-[10px] text-gray-400 uppercase mb-1">Matches / Season End</label>
                                <input
                                    type="datetime-local"
                                    value={schedules.tournamentEndAt}
                                    onChange={(e) => setSchedules(s => ({ ...s, tournamentEndAt: e.target.value }))}
                                    className="w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
                                />
                            </div>
                        </div>
                    </div>

                    <div>
                        <label className="block text-[11px] font-bold text-gray-400 uppercase mb-1">
                            Audit Reason {isClosedOrArchived && '(Required for closed season override)'}
                        </label>
                        <input
                            type="text"
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            placeholder="Reason for updating season settings..."
                            required={isClosedOrArchived}
                            className="w-full bg-black/30 border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white"
                        />
                    </div>

                    <div className="flex justify-end gap-3 pt-3 border-t border-white/10">
                        <button
                            type="button"
                            onClick={onClose}
                            className="px-4 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 text-gray-300 text-sm font-bold"
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            disabled={saving}
                            className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-sm font-bold flex items-center gap-2"
                        >
                            <Save size={16} />
                            {saving ? 'Saving...' : 'Save Changes'}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
};

export default EditTournamentModal;
