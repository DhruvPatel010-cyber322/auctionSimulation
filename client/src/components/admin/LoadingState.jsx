import React from 'react';
import { cn } from '../../lib/utils';

const LoadingState = ({
    label = 'Loading data...',
    fullScreen = false,
    className = ''
}) => {
    return (
        <div
            className={cn(
                'flex flex-col items-center justify-center gap-3 text-[#64748B]',
                fullScreen ? 'min-h-[60vh]' : 'py-12',
                className
            )}
            role="status"
            aria-live="polite"
        >
            <div className="w-8 h-8 rounded-full border-2 border-[#E2E8F0] border-t-[#059669] animate-spin" />
            <p className="text-xs font-medium text-[#64748B]">{label}</p>
        </div>
    );
};

export default LoadingState;
