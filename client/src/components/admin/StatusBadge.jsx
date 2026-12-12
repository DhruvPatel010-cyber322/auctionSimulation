import React from 'react';
import { cn } from '../../lib/utils';
import { getSeasonPhaseMeta, LIFECYCLE_BADGE_CLASSES } from '../../utils/seasonStatus';

const VARIANT_CLASSES = {
    green: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    gold: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    blue: 'bg-blue-500/15 text-blue-300 border-blue-500/30',
    danger: 'bg-red-500/15 text-red-300 border-red-500/30',
    neutral: 'bg-slate-500/15 text-slate-300 border-slate-500/30'
};

/**
 * Unified sports-dashboard badge supporting season phases, technical lifecycle statuses,
 * and semantic variants.
 */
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
        badgeClass = meta.badgeClass;
    } else if (lifecycle) {
        resolvedLabel = resolvedLabel || lifecycle;
        badgeClass = LIFECYCLE_BADGE_CLASSES[lifecycle] || VARIANT_CLASSES.neutral;
    }

    return (
        <span
            className={cn(
                'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold tracking-wide border whitespace-nowrap',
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
