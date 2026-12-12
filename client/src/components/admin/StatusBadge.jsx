import React from 'react';
import { cn } from '../../lib/utils';
import { getSeasonPhaseMeta } from '../../utils/seasonStatus';

const VARIANT_CLASSES = {
    green: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    gold: 'bg-amber-50 text-amber-700 border-amber-200',
    blue: 'bg-blue-50 text-blue-700 border-blue-200',
    danger: 'bg-red-50 text-red-700 border-red-200',
    neutral: 'bg-slate-100 text-slate-700 border-slate-200'
};

const LIGHT_LIFECYCLE_CLASSES = {
    OPEN: 'bg-sky-50 text-sky-700 border-sky-200',
    ACTIVE: 'bg-blue-50 text-blue-700 border-blue-200',
    RUNNING: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    CLOSED: 'bg-red-50 text-red-700 border-red-200',
    ARCHIVED: 'bg-slate-100 text-slate-600 border-slate-200'
};

const StatusBadge = ({
    label,
    phase = null,
    lifecycle = null,
    variant = 'neutral',
    pulse = false,
    className = ''
}) => {
    let resolvedLabel = label;
    let badgeClass = VARIANT_CLASSES[variant] || VARIANT_CLASSES.neutral;

    if (phase) {
        const meta = getSeasonPhaseMeta(phase);
        resolvedLabel = resolvedLabel || meta.label;
        badgeClass = meta.lightBadgeClass || meta.badgeClass;
    } else if (lifecycle) {
        resolvedLabel = resolvedLabel || lifecycle;
        badgeClass = LIGHT_LIFECYCLE_CLASSES[lifecycle] || VARIANT_CLASSES.neutral;
    }

    return (
        <span
            className={cn(
                'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium border whitespace-nowrap',
                badgeClass,
                className
            )}
        >
            {pulse && (
                <span className="w-1.5 h-1.5 rounded-full bg-current animate-pulse" aria-hidden="true" />
            )}
            <span>{resolvedLabel}</span>
        </span>
    );
};

export default StatusBadge;
