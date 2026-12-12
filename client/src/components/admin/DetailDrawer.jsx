import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import { cn } from '../../lib/utils';

const DetailDrawer = ({
    open,
    title,
    subtitle = null,
    badge = null,
    onClose,
    widthClass = 'max-w-xl',
    footer = null,
    children
}) => {
    useEffect(() => {
        if (!open) return;
        const onKey = (e) => {
            if (e.key === 'Escape') onClose?.();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [open, onClose]);

    if (!open) return null;

    return (
        <div
            className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end"
            role="dialog"
            aria-modal="true"
            onClick={onClose}
        >
            <div
                className={cn(
                    'bg-white border-l border-[#E2E8F0] w-full h-full flex flex-col shadow-xl',
                    widthClass
                )}
                onClick={(e) => e.stopPropagation()}
            >
                <div className="px-6 py-4 border-b border-[#E2E8F0] flex items-start justify-between gap-4 shrink-0">
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-base font-semibold text-[#111827] truncate">{title}</h3>
                            {badge}
                        </div>
                        {subtitle && (
                            <p className="text-xs text-[#64748B] mt-0.5 truncate">{subtitle}</p>
                        )}
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        className="p-1.5 rounded-lg text-[#64748B] hover:text-[#111827] hover:bg-[#F8FAFC] transition-colors shrink-0"
                        aria-label="Close detail panel"
                    >
                        <X size={18} />
                    </button>
                </div>

                <div className="flex-1 overflow-y-auto p-6 space-y-5">{children}</div>

                {footer && (
                    <div className="px-6 py-4 border-t border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-end gap-2.5 shrink-0">
                        {footer}
                    </div>
                )}
            </div>
        </div>
    );
};

export default DetailDrawer;
