import React from 'react';
import { cn } from '../../lib/utils';

const ACCENT_CLASSES = {
    green: 'bg-emerald-500/15 text-admin-green border-emerald-500/25',
    gold: 'bg-amber-500/15 text-admin-gold border-amber-500/25',
    blue: 'bg-blue-500/15 text-admin-info border-blue-500/25',
    danger: 'bg-red-500/15 text-admin-danger border-red-500/25',
    neutral: 'bg-white/5 text-slate-300 border-white/10'
};

/**
 * Sports-dashboard KPI / summary statistic card with tabular numbers.
 */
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
                'bg-admin-card border border-white/[0.08] rounded-2xl p-5 flex items-start justify-between gap-4 shadow-sm',
                className
            )}
        >
            <div className="min-w-0">
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-400 truncate">
                    {label}
                </p>
                <p className="mt-2 text-2xl font-bold text-white tabular-nums tracking-tight">
                    {value}
                </p>
                {subtext && (
                    <p className="mt-1 text-xs text-slate-400 truncate">
                        {subtext}
                    </p>
                )}
            </div>
            {Icon && (
                <div
                    className={cn(
                        'w-10 h-10 rounded-xl border flex items-center justify-center shrink-0',
                        ACCENT_CLASSES[accent] || ACCENT_CLASSES.green
                    )}
                >
                    <Icon size={18} aria-hidden="true" />
                </div>
            )}
        </div>
    );
};

export default StatCard;
