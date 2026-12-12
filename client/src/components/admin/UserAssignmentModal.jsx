import React, { useEffect, useState } from 'react';
import { X, Check, AlertCircle } from 'lucide-react';
import { cn } from '../../lib/utils';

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
            className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4 overflow-y-auto"
            role="dialog"
            aria-modal="true"
            aria-labelledby="user-assign-title"
        >
            <div className="bg-white border border-[#E2E8F0] rounded-xl max-w-xl w-full p-6 shadow-xl my-8 space-y-5">
                <div className="flex items-start justify-between gap-3 border-b border-[#E2E8F0] pb-4">
                    <div>
                        <h3 id="user-assign-title" className="text-base font-semibold text-[#111827]">
                            {user.teamCode ? 'Change Assigned Team' : 'Assign Franchise Team'}
                        </h3>
                        <p className="text-xs text-[#64748B] mt-0.5">
                            Participant:{' '}
                            <span className="font-medium text-[#111827]">
                                {user.username || user.name || 'User'}
                            </span>
                            {user.teamCode && ` · Current: ${user.teamCode}`}
                            {seasonLabel && ` · ${seasonLabel}`}
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        disabled={submitting}
                        className="p-1.5 rounded-lg text-[#64748B] hover:text-[#111827] hover:bg-[#F8FAFC] transition-colors"
                        aria-label="Close modal"
                    >
                        <X size={18} />
                    </button>
                </div>

                {error && (
                    <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-[#DC2626] text-xs font-medium flex items-center gap-2">
                        <AlertCircle size={15} className="shrink-0" />
                        <span>{error}</span>
                    </div>
                )}

                {teams.length === 0 ? (
                    <p className="text-sm text-[#64748B] text-center py-6">No teams available in this season.</p>
                ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 max-h-80 overflow-y-auto pr-1">
                        {teams.map((team) => {
                            const code = String(team.code || team.id || '').toUpperCase();
                            const isSelected = selectedCode === code;
                            const isTaken = Boolean(team.isTaken);
                            return (
                                <button
                                    key={code}
                                    type="button"
                                    disabled={isTaken}
                                    onClick={() => setSelectedCode(code)}
                                    className={cn(
                                        'p-3 rounded-lg border text-left flex items-center justify-between gap-2 transition-colors',
                                        isSelected
                                            ? 'border-[#059669] bg-emerald-50/70'
                                            : isTaken
                                            ? 'border-[#E2E8F0] bg-[#F8FAFC] opacity-55 cursor-not-allowed'
                                            : 'border-[#E2E8F0] bg-white hover:border-slate-300'
                                    )}
                                >
                                    <div className="min-w-0">
                                        <p className="text-xs font-semibold text-[#111827]">{code}</p>
                                        <p className="text-xs text-[#64748B] truncate">{team.name}</p>
                                    </div>
                                    <span
                                        className={cn(
                                            'text-[11px] font-medium px-2 py-0.5 rounded-full shrink-0',
                                            isTaken
                                                ? 'bg-slate-100 text-[#64748B]'
                                                : isSelected
                                                ? 'bg-[#059669] text-white'
                                                : 'bg-emerald-50 text-emerald-700'
                                        )}
                                    >
                                        {isTaken ? 'Taken' : isSelected ? 'Selected' : 'Available'}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                )}

                <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[#E2E8F0]">
                    <button
                        type="button"
                        onClick={onClose}
                        disabled={submitting}
                        className="px-4 py-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-sm font-medium text-[#111827]"
                    >
                        Cancel
                    </button>
                    <button
                        type="button"
                        onClick={handleConfirm}
                        disabled={!selectedCode || submitting}
                        className="px-4 py-2 rounded-lg bg-[#059669] hover:bg-[#047857] disabled:opacity-50 text-white text-sm font-medium inline-flex items-center gap-1.5"
                    >
                        <Check size={14} />
                        <span>{submitting ? 'Assigning...' : selectedCode ? `Assign to ${selectedCode}` : 'Select a Team'}</span>
                    </button>
                </div>
            </div>
        </div>
    );
};

export default UserAssignmentModal;
