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
                'flex flex-col items-center justify-center gap-3 text-slate-300',
                fullScreen ? 'min-h-[60vh]' : 'py-12',
                className
            )}
            role="status"
            aria-live="polite"
        >
            <div className="w-9 h-9 rounded-full border-2 border-white/10 border-t-admin-green animate-spin" />
            <p className="text-xs font-medium text-slate-400 tracking-wide">{label}</p>
        </div>
    );
};

export default LoadingState;
