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

        setSaving(true);
        try {
            const payload = {
                name: name.trim(),
                description: description.trim(),
                logo: logo.trim() || null,
                status,
                config: {
                    defaultPurse: Number(defaultPurse) || 120,
                    defaultSelectionMode,
                    maxSquadSize: Number(maxSquadSize) || 25,
                    maxOverseas: Number(maxOverseas) || 8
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

    return (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
            <div className="bg-auction-surface border border-white/10 rounded-3xl max-w-xl w-full p-6 shadow-2xl my-8">
                <div className="flex items-center justify-between border-b border-white/10 pb-4 mb-5">
                    <div>
                        <h3 className="text-xl font-black text-white">Edit Parent Tournament</h3>
                        <p className="text-xs text-gray-400 mt-0.5">
                            Slug: <code className="text-gray-300">{tournament.slug || '—'}</code> · Status:{' '}
                            <span className="font-bold text-white">{tournament.status}</span>
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-gray-400 hover:text-white transition-colors"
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
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                            <label className="block text-[11px] font-bold text-gray-400 uppercase mb-1">Tournament Name *</label>
                            <input
                                type="text"
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                                className="w-full bg-black/30 border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white font-semibold"
                                required
                            />
                        </div>
                        <div>
                            <label className="block text-[11px] font-bold text-gray-400 uppercase mb-1">Status</label>
                            <select
                                value={status}
                                onChange={(e) => setStatus(e.target.value)}
                                className="w-full bg-black/30 border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white font-semibold"
                            >
                                <option value="ACTIVE" className="text-black">ACTIVE</option>
                                <option value="INACTIVE" className="text-black">INACTIVE</option>
                                <option value="ARCHIVED" className="text-black">ARCHIVED</option>
                            </select>
                        </div>
                    </div>

                    <div>
                        <label className="block text-[11px] font-bold text-gray-400 uppercase mb-1">Description</label>
                        <textarea
                            rows={2}
                            value={description}
                            onChange={(e) => setDescription(e.target.value)}
                            placeholder="Overview of this fantasy competition..."
                            className="w-full bg-black/30 border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white"
                        />
                    </div>

                    <div>
                        <label className="block text-[11px] font-bold text-gray-400 uppercase mb-1">Logo URL (Optional)</label>
                        <input
                            type="text"
                            value={logo}
                            onChange={(e) => setLogo(e.target.value)}
                            placeholder="https://..."
                            className="w-full bg-black/30 border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white"
                        />
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-4 rounded-2xl bg-black/25 border border-white/10">
                        <div>
                            <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1">Default Purse (Cr)</label>
                            <input
                                type="number"
                                min="1"
                                step="1"
                                value={defaultPurse}
                                onChange={(e) => setDefaultPurse(e.target.value)}
                                className="w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
                            />
                        </div>
                        <div>
                            <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1">Max Squad</label>
                            <input
                                type="number"
                                min="11"
                                step="1"
                                value={maxSquadSize}
                                onChange={(e) => setMaxSquadSize(e.target.value)}
                                className="w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
                            />
                        </div>
                        <div>
                            <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1">Max Overseas</label>
                            <input
                                type="number"
                                min="0"
                                step="1"
                                value={maxOverseas}
                                onChange={(e) => setMaxOverseas(e.target.value)}
                                className="w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
                            />
                        </div>
                        <div>
                            <label className="block text-[10px] font-bold text-gray-400 uppercase mb-1">Default Mode</label>
                            <select
                                value={defaultSelectionMode}
                                onChange={(e) => setDefaultSelectionMode(e.target.value)}
                                className="w-full bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-xs text-white"
                            >
                                <option value="USER_CHOICE" className="text-black">USER_CHOICE</option>
                                <option value="ADMIN_ASSIGN" className="text-black">ADMIN_ASSIGN</option>
                            </select>
                        </div>
                    </div>

                    <div>
                        <label className="block text-[11px] font-bold text-gray-400 uppercase mb-1">Audit Reason</label>
                        <input
                            type="text"
                            value={reason}
                            onChange={(e) => setReason(e.target.value)}
                            placeholder="Reason for updating parent tournament settings..."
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

export default EditParentTournamentModal;
