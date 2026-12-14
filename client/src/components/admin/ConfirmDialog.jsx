import React, { useEffect } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { cn } from '../../lib/utils';

const BUTTON_VARIANTS = {
    danger: 'bg-[#DC2626] hover:bg-red-700 text-white',
    green: 'bg-[#059669] hover:bg-[#047857] text-white',
    gold: 'bg-[#D97706] hover:bg-amber-700 text-white'
};

const ConfirmDialog = ({
    open,
    title = 'Confirm Action',
    description = '',
    confirmLabel = 'Confirm',
    cancelLabel = 'Cancel',
    variant = 'danger',
    loading = false,
    onConfirm,
    onCancel,
    maxWidthClass = 'max-w-md',
    children = null
}) => {
    useEffect(() => {
        if (!open) return;
        const onKeyDown = (e) => {
            if (e.key === 'Escape' && !loading) onCancel?.();
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [open, loading, onCancel]);

    if (!open) return null;

    return (
        <div
            className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-dialog-title"
        >
            <div className={cn('bg-white border border-[#E2E8F0] rounded-xl w-full p-6 shadow-xl space-y-4', maxWidthClass)}>
                <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                        <div
                            className={cn(
                                'w-9 h-9 rounded-lg flex items-center justify-center shrink-0',
                                variant === 'danger'
                                    ? 'bg-red-50 text-[#DC2626]'
                                    : variant === 'gold'
                                    ? 'bg-amber-50 text-[#D97706]'
                                    : 'bg-emerald-50 text-[#059669]'
                            )}
                        >
                            <AlertTriangle size={18} />
                        </div>
                        <h3 id="confirm-dialog-title" className="text-base font-semibold text-[#111827]">
                            {title}
                        </h3>
                    </div>
                    <button
                        type="button"
                        onClick={onCancel}
                        disabled={loading}
                        className="p-1.5 rounded-lg text-[#64748B] hover:text-[#111827] hover:bg-[#F8FAFC] transition-colors"
                        aria-label="Close dialog"
                    >
                        <X size={16} />
                    </button>
                </div>

                {description && (
                    <p className="text-sm text-[#64748B] leading-relaxed">{description}</p>
                )}

                {children}

                <div className="flex items-center justify-end gap-2.5 pt-2">
                    <button
                        type="button"
                        onClick={onCancel}
                        disabled={loading}
                        className="px-4 py-2 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-sm font-medium text-[#111827] transition-colors"
                    >
                        {cancelLabel}
                    </button>
                    <button
                        type="button"
                        onClick={onConfirm}
                        disabled={loading}
                        className={cn(
                            'px-4 py-2 rounded-lg text-sm font-medium transition-colors disabled:opacity-50',
                            BUTTON_VARIANTS[variant] || BUTTON_VARIANTS.danger
                        )}
                    >
                        {loading ? 'Processing...' : confirmLabel}
                    </button>
                </div>
            </div>
        </div>
    );
};

export default ConfirmDialog;
