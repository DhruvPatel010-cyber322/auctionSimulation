import React from 'react';
import { Inbox } from 'lucide-react';
import { cn } from '../../lib/utils';

const EmptyState = ({
    icon = Inbox,
    title = 'No records found',
    description = 'There are no items to display here yet.',
    action = null,
    className = ''
}) => {
    const Icon = icon || Inbox;
    return (
        <div
            className={cn(
                'bg-white border border-[#E2E8F0] rounded-lg p-10 text-center flex flex-col items-center justify-center',
                className
            )}
        >
            <div className="w-11 h-11 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] flex items-center justify-center text-[#64748B] mb-3">
                <Icon size={20} aria-hidden="true" />
            </div>
            <h3 className="text-sm font-semibold text-[#111827]">{title}</h3>
            {description && (
                <p className="mt-1 text-sm text-[#64748B] max-w-md leading-relaxed">
                    {description}
                </p>
            )}
            {action && <div className="mt-4">{action}</div>}
        </div>
    );
};

export default EmptyState;
