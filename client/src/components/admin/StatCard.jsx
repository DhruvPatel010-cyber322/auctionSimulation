import React from 'react';
import { cn } from '../../lib/utils';

const ACCENT_CLASSES = {
    green: 'bg-emerald-50 text-[#059669]',
    gold: 'bg-amber-50 text-[#D97706]',
    blue: 'bg-blue-50 text-[#2563EB]',
    danger: 'bg-red-50 text-[#DC2626]',
    neutral: 'bg-slate-100 text-[#64748B]'
};

const StatCard = ({
    label,
    value,
    subtext = null,
    icon: Icon = null,
    accent = 'green',
    className = ''
}) => {
    return (
        <div
            className={cn(
                'bg-white border border-[#E2E8F0] rounded-lg p-5 flex items-start justify-between gap-4',
                className
            )}
        >
            <div className="min-w-0">
                <p className="text-xs font-medium text-[#64748B] truncate">{label}</p>
                <p className="mt-1.5 text-2xl font-semibold text-[#111827] tabular-nums tracking-tight">
                    {value}
                </p>
                {subtext && (
                    <p className="mt-1 text-xs text-[#64748B] truncate">{subtext}</p>
                )}
            </div>
            {Icon && (
                <div
                    className={cn(
                        'w-9 h-9 rounded-lg flex items-center justify-center shrink-0',
                        ACCENT_CLASSES[accent] || ACCENT_CLASSES.green
                    )}
                >
                    <Icon size={17} aria-hidden="true" />
                </div>
            )}
        </div>
    );
};

export default StatCard;
