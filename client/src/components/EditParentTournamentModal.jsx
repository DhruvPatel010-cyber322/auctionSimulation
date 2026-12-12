import React, { useState, useEffect } from 'react';
import { X, Save, AlertCircle } from 'lucide-react';
import { updateAdminParentTournament } from '../services/api';

const EditParentTournamentModal = ({ tournament, onClose, onSaved }) => {
    const [name, setName] = useState(tournament?.name || '');
    const [description, setDescription] = useState(tournament?.description || '');
    const [logo, setLogo] = useState(tournament?.logo || '');
    const [status, setStatus] = useState(tournament?.status || 'ACTIVE');
    const [defaultPurse, setDefaultPurse] = useState(String(tournament?.config?.defaultPurse ?? 120));
    const [defaultSelectionMode, setDefaultSelectionMode] = useState(tournament?.config?.defaultSelectionMode || 'USER_CHOICE');
    const [maxSquadSize, setMaxSquadSize] = useState(String(tournament?.config?.maxSquadSize ?? 25));
    const [maxOverseas, setMaxOverseas] = useState(String(tournament?.config?.maxOverseas ?? 8));
    const [bidDuration, setBidDuration] = useState(String(tournament?.config?.bidDuration ?? 30));
    const [transitionDuration, setTransitionDuration] = useState(String(tournament?.config?.transitionDuration ?? 5));
    const [reason, setReason] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        if (!tournament) return;
        setName(tournament.name || '');
        setDescription(tournament.description || '');
        setLogo(tournament.logo || '');
        setStatus(tournament.status || 'ACTIVE');
        setDefaultPurse(String(tournament.config?.defaultPurse ?? 120));
        setDefaultSelectionMode(tournament.config?.defaultSelectionMode || 'USER_CHOICE');
        setMaxSquadSize(String(tournament.config?.maxSquadSize ?? 25));
        setMaxOverseas(String(tournament.config?.maxOverseas ?? 8));
        setBidDuration(String(tournament.config?.bidDuration ?? 30));
        setTransitionDuration(String(tournament.config?.transitionDuration ?? 5));
        setReason('');
        setError('');
    }, [tournament]);

    if (!tournament) return null;

    const handleSubmit = async (e) => {
        e.preventDefault();
        setError('');
        if (!name.trim()) {
            return setError('Parent tournament name is required.');
        }

        const purse = Number(defaultPurse);
        const squadMax = Number(maxSquadSize);
        const overseasMax = Number(maxOverseas);
        const bidSec = Number(bidDuration);
        const transitionSec = Number(transitionDuration);

        if (defaultPurse === '' || !Number.isFinite(purse) || purse <= 0) {
            return setError('Default purse must be greater than 0 Cr.');
        }
        if (maxSquadSize === '' || !Number.isInteger(squadMax) || squadMax < 1) {
            return setError('Max squad size must be a whole number >= 1.');
        }
        if (maxOverseas === '' || !Number.isInteger(overseasMax) || overseasMax < 0 || overseasMax > squadMax) {
            return setError('Max overseas players must be between 0 and max squad size.');
        }
        if (bidDuration === '' || !Number.isInteger(bidSec) || bidSec < 1) {
            return setError('Bid duration must be a whole number >= 1 second.');
        }
        if (transitionDuration === '' || !Number.isInteger(transitionSec) || transitionSec < 0) {
            return setError('Automatic transition delay must be a whole number >= 0 seconds.');
        }

        setSaving(true);
        try {
            const payload = {
                name: name.trim(),
                description: description.trim(),
                logo: logo.trim() || null,
                status,
                config: {
                    leagueType: 'IPL',
                    defaultPurse: purse,
                    defaultSelectionMode,
                    maxSquadSize: squadMax,
                    maxOverseas: overseasMax,
                    bidDuration: bidSec,
                    transitionDuration: transitionSec
                },
                reason: reason.trim() || 'Admin edited parent tournament details'
            };

            const res = await updateAdminParentTournament(tournament._id, payload);
            onSaved?.(res.tournament);
            onClose();
        } catch (err) {
            setError(err.response?.data?.message || err.message || 'Failed to update parent tournament.');
        } finally {
            setSaving(false);
        }
    };

    const inputClass =
        'w-full bg-white border border-[#E2E8F0] rounded-lg px-3 py-2 text-sm text-[#111827] placeholder-[#94A3B8] focus:outline-none focus:border-[#059669]';
    const labelClass = 'block text-xs font-medium text-[#64748B] mb-1';

    return (
        <div
            className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4 overflow-y-auto"
            role="dialog"
            aria-modal="true"
        >
            <div className="bg-white border border-[#E2E8F0] rounded-xl max-w-xl w-full p-6 shadow-xl my-8">
                <div className="flex items-start justify-between border-b border-[#E2E8F0] pb-4 mb-5">
                    <div>
                        <h3 className="text-base font-semibold text-[#111827]">Edit Parent Tournament</h3>
                        <p className="text-xs text-[#64748B] mt-0.5">
                            Slug: <span className="font-mono text-[#111827]">{tournament.slug || '—'}</span> · Status: {tournament.status}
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
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                            <label className={labelClass}>Tournament Name *</label>
                            <input
                                type="text"
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                                className={inputClass}
                                required
                            />
                        </div>
                        <div>
                            <label className={labelClass}>Status</label>
                            <select
                                value={status}
                                onChange={(e) => setStatus(e.target.value)}
                                className={inputClass}
                            >
                                <option value="ACTIVE">ACTIVE</option>
                                <option value="INACTIVE">INACTIVE</option>
                                <option value="ARCHIVED">ARCHIVED</option>
                            </select>
                        </div>
                    </div>

                    <div>
                        <label className={labelClass}>Description</label>
                        <textarea
                            rows={2}
                            value={description}
                            onChange={(e) => setDescription(e.target.value)}
                            placeholder="Overview of this competition..."
                            className={inputClass}
                        />
                    </div>

                    <div>
                        <label className={labelClass}>Logo URL (Optional)</label>
                        <input
                            type="text"
                            value={logo}
                            onChange={(e) => setLogo(e.target.value)}
                            placeholder="https://..."
                            className={inputClass}
                        />
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 p-4 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
                        <div>
                            <label className={labelClass}>Initial Purse (₹ Cr)</label>
                            <input
                                type="number"
                                min="1"
                                step="any"
                                value={defaultPurse}
                                onChange={(e) => setDefaultPurse(e.target.value)}
                                className={`${inputClass} tabular-nums`}
                            />
                        </div>
                        <div>
                            <label className={labelClass}>Max Squad</label>
                            <input
                                type="number"
                                min="1"
                                step="1"
                                value={maxSquadSize}
                                onChange={(e) => setMaxSquadSize(e.target.value)}
                                className={`${inputClass} tabular-nums`}
                            />
                        </div>
                        <div>
                            <label className={labelClass}>Max Overseas</label>
                            <input
                                type="number"
                                min="0"
                                step="1"
                                value={maxOverseas}
                                onChange={(e) => setMaxOverseas(e.target.value)}
                                className={`${inputClass} tabular-nums`}
                            />
                        </div>
                        <div>
                            <label className={labelClass}>Bid Duration (sec)</label>
                            <input
                                type="number"
                                min="1"
                                step="1"
                                value={bidDuration}
                                onChange={(e) => setBidDuration(e.target.value)}
                                className={`${inputClass} tabular-nums`}
                            />
                        </div>
                        <div>
                            <label className={labelClass}>Next Delay (sec)</label>
                            <input
                                type="number"
                                min="0"
                                step="1"
                                value={transitionDuration}
                                onChange={(e) => setTransitionDuration(e.target.value)}
                                className={`${inputClass} tabular-nums`}
                            />
                        </div>
                        <div>
                            <label className={labelClass}>Default Mode</label>
                            <select
                                value={defaultSelectionMode}
                                onChange={(e) => setDefaultSelectionMode(e.target.value)}
                                className={inputClass}
                            >
                                <option value="USER_CHOICE">USER_CHOICE</option>
                                <option value="ADMIN_ASSIGN">ADMIN_ASSIGN</option>
                            </select>
                        </div>
                    </div>

                    <div>
                        <label className={labelClass}>Audit Reason</label>
                        <input
                            type="text"
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            placeholder="Reason for updating parent tournament settings..."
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

export default EditParentTournamentModal;
