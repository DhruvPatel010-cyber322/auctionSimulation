import React from 'react';
import { Inbox } from 'lucide-react';
import { cn } from '../../lib/utils';

const EmptyState = ({
    icon: Icon = Inbox,
    title = 'No records found',
    description = 'There are no items to display here yet.',
    action = null,
    className = ''
}) => {
    return (
        <div
            className={cn(
                'bg-admin-card border border-white/[0.08] rounded-2xl p-8 text-center flex flex-col items-center justify-center',
                className
            )}
        >
            <div className="w-12 h-12 rounded-2xl bg-admin-navy-light border border-white/10 flex items-center justify-center text-slate-400 mb-3">
                <Icon size={22} aria-hidden="true" />
            </div>
            <h3 className="text-sm font-semibold text-white">{title}</h3>
            {description && (
                <p className="mt-1 text-xs text-slate-400 max-w-md leading-relaxed">
                    {description}
                </p>
            )}
            {action && <div className="mt-4">{action}</div>}
        </div>
    );
};

export default EmptyState;
