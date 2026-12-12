import React, { useEffect, useState } from 'react';
import { X, Plus, AlertCircle } from 'lucide-react';
import { createAdminParentTournament, updateAdminParentTournament } from '../../services/api';

/**
 * Reusable modal for creating a new Parent Tournament (competition/league).
 * Uses existing backend API without inventing unsupported fields.
 */
const CreateParentTournamentModal = ({ open, onClose, onCreated }) => {
    const [name, setName] = useState('');
    const [description, setDescription] = useState('');
    const [logo, setLogo] = useState('');
    const [status, setStatus] = useState('ACTIVE');
    const [defaultPurse, setDefaultPurse] = useState('120');
    const [defaultSelectionMode, setDefaultSelectionMode] = useState('USER_CHOICE');
    const [maxSquadSize, setMaxSquadSize] = useState('25');
    const [maxOverseas, setMaxOverseas] = useState('8');
    const [bidDuration, setBidDuration] = useState('30');
    const [transitionDuration, setTransitionDuration] = useState('5');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        if (!open) return;
        setError('');
        const onKeyDown = (e) => {
            if (e.key === 'Escape' && !saving) onClose?.();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [open, saving, onClose]);

    if (!open) return null;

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
            return setError('Default initial purse must be greater than 0 Cr.');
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
            const res = await createAdminParentTournament({
                name: name.trim(),
                description: description.trim(),
                logo: logo.trim() || null,
                config: {
                    leagueType: 'IPL',
                    defaultPurse: purse,
                    defaultSelectionMode,
                    maxSquadSize: squadMax,
                    maxOverseas: overseasMax,
                    bidDuration: bidSec,
                    transitionDuration: transitionSec
                }
            });

            let created = res.tournament;
            if (created?._id && status && status !== 'ACTIVE') {
                const updatedRes = await updateAdminParentTournament(created._id, {
                    status,
                    reason: `Initial tournament status set to ${status}`
                });
                created = updatedRes?.tournament || created;
            }

            setName('');
            setDescription('');
            setLogo('');
            setStatus('ACTIVE');
            setDefaultPurse('120');
            setDefaultSelectionMode('USER_CHOICE');
            setMaxSquadSize('25');
            setMaxOverseas('8');
            setBidDuration('30');
            setTransitionDuration('5');

            onCreated?.(created);
            onClose?.();
        } catch (err) {
            setError(err.response?.data?.message || err.message || 'Failed to create parent tournament.');
        } finally {
            setSaving(false);
        }
    };

    return (
        <div
            className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-parent-title"
        >
            <div className="bg-admin-card border border-white/10 rounded-2xl max-w-xl w-full p-6 shadow-2xl my-8">
                <div className="flex items-center justify-between border-b border-white/[0.08] pb-4 mb-5">
                    <div>
                        <h3 id="create-parent-title" className="text-lg font-bold text-white">
                            Create Parent Tournament
                        </h3>
                        <p className="text-xs text-slate-400 mt-0.5">
                            Define an IPL series container. Child seasons are created separately inside it.
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        disabled={saving}
                        className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white transition-colors"
                        aria-label="Close modal"
                    >
                        <X size={18} />
                    </button>
                </div>

                {error && (
                    <div className="mb-4 p-3 rounded-xl bg-red-500/15 border border-red-500/30 text-red-200 text-xs font-semibold flex items-center gap-2">
                        <AlertCircle size={16} className="shrink-0" />
                        <span>{error}</span>
                    </div>
                )}

                <form onSubmit={handleSubmit} className="space-y-4">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                            <label className="block text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-1">
                                Tournament Name *
                            </label>
                            <input
                                type="text"
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                                placeholder="e.g. IPL Fantasy League"
                                className="w-full bg-admin-navy border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white font-medium focus:outline-none focus:border-admin-green/60"
                                required
                            />
                        </div>
                        <div>
                            <label className="block text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-1">
                                Status
                            </label>
                            <select
                                value={status}
                                onChange={(e) => setStatus(e.target.value)}
                                className="w-full bg-admin-navy border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white font-medium focus:outline-none focus:border-admin-green/60"
                            >
                                <option value="ACTIVE">ACTIVE</option>
                                <option value="INACTIVE">INACTIVE</option>
                                <option value="ARCHIVED">ARCHIVED</option>
                            </select>
                        </div>
                    </div>

                    <div>
                        <label className="block text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-1">
                            Description
                        </label>
                        <textarea
                            rows={2}
                            value={description}
                            onChange={(e) => setDescription(e.target.value)}
                            placeholder="Overview of this fantasy competition..."
                            className="w-full bg-admin-navy border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-admin-green/60"
                        />
                    </div>

                    <div>
                        <label className="block text-[11px] font-semibold text-slate-400 uppercase tracking-wider mb-1">
                            Logo URL (Optional)
                        </label>
                        <input
                            type="text"
                            value={logo}
                            onChange={(e) => setLogo(e.target.value)}
                            placeholder="https://..."
                            className="w-full bg-admin-navy border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-admin-green/60"
                        />
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 p-4 rounded-2xl bg-admin-navy-light border border-white/[0.08]">
                        <div>
                            <label className="block text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">
                                Initial Purse (₹ Cr)
                            </label>
                            <input
                                type="number"
                                min="1"
                                step="any"
                                value={defaultPurse}
                                onChange={(e) => setDefaultPurse(e.target.value)}
                                className="w-full bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-xs text-white tabular-nums"
                            />
                        </div>
                        <div>
                            <label className="block text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">
                                Max Squad (Players)
                            </label>
                            <input
                                type="number"
                                min="1"
                                step="1"
                                value={maxSquadSize}
                                onChange={(e) => setMaxSquadSize(e.target.value)}
                                className="w-full bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-xs text-white tabular-nums"
                            />
                        </div>
                        <div>
                            <label className="block text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">
                                Max Overseas (Squad)
                            </label>
                            <input
                                type="number"
                                min="0"
                                step="1"
                                value={maxOverseas}
                                onChange={(e) => setMaxOverseas(e.target.value)}
                                className="w-full bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-xs text-white tabular-nums"
                            />
                        </div>
                        <div>
                            <label className="block text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">
                                Bid Duration (sec)
                            </label>
                            <input
                                type="number"
                                min="1"
                                step="1"
                                value={bidDuration}
                                onChange={(e) => setBidDuration(e.target.value)}
                                className="w-full bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-xs text-white tabular-nums"
                            />
                        </div>
                        <div>
                            <label className="block text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">
                                Next Delay (sec)
                            </label>
                            <input
                                type="number"
                                min="0"
                                step="1"
                                value={transitionDuration}
                                onChange={(e) => setTransitionDuration(e.target.value)}
                                className="w-full bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-xs text-white tabular-nums"
                            />
                        </div>
                        <div>
                            <label className="block text-[10px] font-semibold text-slate-400 uppercase tracking-wider mb-1">
                                Default Mode
                            </label>
                            <select
                                value={defaultSelectionMode}
                                onChange={(e) => setDefaultSelectionMode(e.target.value)}
                                className="w-full bg-admin-navy border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
                            >
                                <option value="USER_CHOICE">USER_CHOICE</option>
                                <option value="ADMIN_ASSIGN">ADMIN_ASSIGN</option>
                            </select>
                        </div>
                    </div>

                    <div className="flex justify-end gap-3 pt-3 border-t border-white/[0.08]">
                        <button
                            type="button"
                            onClick={onClose}
                            disabled={saving}
                            className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 text-xs font-semibold"
                        >
                            Cancel
                        </button>
                        <button
                            type="submit"
                            disabled={saving}
                            className="px-5 py-2 rounded-xl bg-admin-green hover:bg-emerald-600 disabled:opacity-50 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5"
                        >
                            <Plus size={15} />
                            {saving ? 'Creating...' : 'Create Tournament'}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
};

export default CreateParentTournamentModal;
