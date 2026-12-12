import React from 'react';

export const RouteFallback = ({ dark = false, label = 'Loading view...' }) => (
    <div
        className={
            dark
                ? 'min-h-[60vh] flex flex-col items-center justify-center text-slate-300'
                : 'min-h-[60vh] flex flex-col items-center justify-center text-gray-500'
        }
    >
        <div
            className={
                dark
                    ? 'w-9 h-9 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin mb-3'
                    : 'w-9 h-9 border-4 border-blue-600 border-t-transparent rounded-full animate-spin mb-3'
            }
        />
        <span className="text-xs font-semibold tracking-wide opacity-80">{label}</span>
    </div>
);

export default RouteFallback;
