import React, { useEffect, useState } from 'react';
import { X, Check, AlertCircle } from 'lucide-react';
import TeamSelector from '../TeamSelector';

/**
 * Season-scoped modal for assigning or changing a participant's team.
 * Strictly respects existing backend availability and taken-team states for the active season.
 */
const UserAssignmentModal = ({
    open,
    user,
    teams = [],
    seasonLabel = '',
    onAssign,
    onClose
}) => {
    const [selectedCode, setSelectedCode] = useState(null);
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        if (!open) return;
        setSelectedCode(null);
        setError('');
    }, [open, user]);

    useEffect(() => {
        if (!open) return;
        const onKey = (e) => {
            if (e.key === 'Escape' && !submitting) onClose?.();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [open, submitting, onClose]);

    if (!open || !user) return null;

    const handleConfirm = async () => {
        if (!selectedCode) {
            return setError('Select an available team to assign.');
        }
        setSubmitting(true);
        setError('');
        try {
            await onAssign(user.userId, selectedCode);
            onClose?.();
        } catch (err) {
            setError(err?.response?.data?.message || err?.message || 'Failed to assign team.');
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div
            className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
            role="dialog"
            aria-modal="true"
            aria-labelledby="user-assign-title"
        >
            <div className="bg-admin-card border border-white/10 rounded-2xl max-w-2xl w-full p-6 shadow-2xl my-8 space-y-5">
                <div className="flex items-start justify-between gap-3 border-b border-white/[0.08] pb-4">
                    <div>
                        <h3 id="user-assign-title" className="text-lg font-bold text-white">
                            {user.teamCode ? 'Change Assigned Team' : 'Assign Franchise Team'}
                        </h3>
                        <p className="text-xs text-slate-400 mt-0.5">
                            Participant:{' '}
                            <span className="font-semibold text-white">
                                {user.username || user.name || 'User'}
                            </span>
                            {user.teamCode && (
                                <span>
                                    {' '}· Currently assigned to{' '}
                                    <span className="font-semibold text-admin-gold">{user.teamCode}</span>
                                </span>
                            )}
                            {seasonLabel && <span> · {seasonLabel}</span>}
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        disabled={submitting}
                        className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white transition-colors"
                        aria-label="Close modal"
                    >
                        <X size={18} />
                    </button>
                </div>

                {error && (
                    <div className="p-3 rounded-xl bg-red-500/15 border border-red-500/30 text-red-200 text-xs font-semibold flex items-center gap-2">
                        <AlertCircle size={15} className="shrink-0" />
                        <span>{error}</span>
                    </div>
                )}

                <div className="bg-admin-navy-light border border-white/[0.08] rounded-2xl p-4">
                    <TeamSelector
                        teams={teams}
                        selectedTeam={selectedCode}
                        onSelect={setSelectedCode}
                        isAdminMode={true}
                    />
                </div>

                <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-white/[0.08]">
                    <button
                        type="button"
                        onClick={onClose}
                        disabled={submitting}
                        className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-300"
                    >
                        Cancel
                    </button>
                    <button
                        type="button"
                        onClick={handleConfirm}
                        disabled={!selectedCode || submitting}
                        className="px-5 py-2 rounded-xl bg-admin-green hover:bg-emerald-600 disabled:opacity-50 text-slate-950 text-xs font-bold inline-flex items-center gap-1.5"
                    >
                        <Check size={14} />
                        <span>{submitting ? 'Assigning...' : selectedCode ? `Assign to ${selectedCode.toUpperCase()}` : 'Select a Team'}</span>
                    </button>
                </div>
            </div>
        </div>
    );
};

export default UserAssignmentModal;
