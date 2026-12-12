import React, { useEffect } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { cn } from '../../lib/utils';

const BUTTON_VARIANTS = {
    danger: 'bg-admin-danger hover:bg-red-600 text-white',
    green: 'bg-admin-green hover:bg-emerald-600 text-slate-950 font-semibold',
    gold: 'bg-admin-gold hover:bg-amber-400 text-slate-950 font-semibold'
};

/**
 * Accessible dark confirmation dialog replacing native window.confirm / alert calls.
 */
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
            className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-dialog-title"
        >
            <div className="bg-admin-card border border-white/10 rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4">
                <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                        <div
                            className={cn(
                                'w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border',
                                variant === 'danger'
                                    ? 'bg-red-500/15 text-admin-danger border-red-500/30'
                                    : variant === 'gold'
                                    ? 'bg-amber-500/15 text-admin-gold border-amber-500/30'
                                    : 'bg-emerald-500/15 text-admin-green border-emerald-500/30'
                            )}
                        >
                            <AlertTriangle size={18} />
                        </div>
                        <h3 id="confirm-dialog-title" className="text-base font-bold text-white">
                            {title}
                        </h3>
                    </div>
                    <button
                        type="button"
                        onClick={onCancel}
                        disabled={loading}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/5 transition-colors"
                        aria-label="Close dialog"
                    >
                        <X size={16} />
                    </button>
                </div>

                {description && (
                    <p className="text-sm text-slate-300 leading-relaxed">{description}</p>
                )}

                {children}

                <div className="flex items-center justify-end gap-2.5 pt-2">
                    <button
                        type="button"
                        onClick={onCancel}
                        disabled={loading}
                        className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-300 transition-colors"
                    >
                        {cancelLabel}
                    </button>
                    <button
                        type="button"
                        onClick={onConfirm}
                        disabled={loading}
                        className={cn(
                            'px-4 py-2 rounded-xl text-xs font-semibold transition-colors disabled:opacity-50',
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
