import React from 'react';
import { Trophy } from 'lucide-react';
import { cn } from '../lib/utils';

const ArenaBrandMark = ({ size = 'md', theme = 'light', showWordmark = true, className = '' }) => {
    const iconBox =
        size === 'sm'
            ? 'w-9 h-9 rounded-xl'
            : size === 'lg'
            ? 'w-14 h-14 rounded-2xl'
            : 'w-11 h-11 rounded-2xl';
    const iconSize = size === 'sm' ? 18 : size === 'lg' ? 28 : 22;

    return (
        <div className={cn('inline-flex items-center gap-2.5', className)}>
            <div
                className={cn(
                    iconBox,
                    'bg-gradient-to-br from-emerald-500 to-emerald-700 text-white flex items-center justify-center shadow-md shadow-emerald-600/25 shrink-0'
                )}
            >
                <Trophy size={iconSize} strokeWidth={2.4} aria-hidden="true" />
            </div>
            {showWordmark && (
                <div className="text-left leading-tight">
                    <span
                        className={cn(
                            'block font-black tracking-tight',
                            size === 'sm' ? 'text-base' : size === 'lg' ? 'text-2xl' : 'text-lg',
                            theme === 'dark' ? 'text-white' : 'text-slate-900'
                        )}
                    >
                        Auction <span className={theme === 'dark' ? 'text-emerald-400' : 'text-emerald-600'}>Arena</span>
                    </span>
                </div>
            )}
        </div>
    );
};

export default ArenaBrandMark;
