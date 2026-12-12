import React from 'react';
import { cn } from '../../lib/utils';

const PageHeader = ({
    title,
    description = null,
    badge = null,
    actions = null,
    className = ''
}) => {
    return (
        <div
            className={cn(
                'flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-5 border-b border-[#E2E8F0]',
                className
            )}
        >
            <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2.5">
                    <h2 className="text-xl font-semibold text-[#111827] tracking-tight truncate">
                        {title}
                    </h2>
                    {badge}
                </div>
                {description && (
                    <p className="mt-1 text-sm text-[#64748B] leading-relaxed">
                        {description}
                    </p>
                )}
            </div>
            {actions && (
                <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                    {actions}
                </div>
            )}
        </div>
    );
};

export default PageHeader;
