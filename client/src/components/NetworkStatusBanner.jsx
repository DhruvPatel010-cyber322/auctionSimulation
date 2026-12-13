import React, { useEffect, useState } from 'react';
import { WifiOff } from 'lucide-react';

const NetworkStatusBanner = () => {
    const [isOffline, setIsOffline] = useState(
        typeof navigator !== 'undefined' ? navigator.onLine === false : false
    );

    useEffect(() => {
        if (typeof window === 'undefined') return;
        const onOffline = () => setIsOffline(true);
        const onOnline = () => setIsOffline(false);

        window.addEventListener('offline', onOffline);
        window.addEventListener('online', onOnline);
        return () => {
            window.removeEventListener('offline', onOffline);
            window.removeEventListener('online', onOnline);
        };
    }, []);

    if (!isOffline) return null;

    return (
        <div
            role="status"
            aria-live="polite"
            className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[9998] px-4 py-2 rounded-full bg-amber-950/95 text-amber-100 border border-amber-500/40 shadow-lg text-xs font-semibold flex items-center gap-2 pointer-events-none"
        >
            <WifiOff size={14} className="text-amber-400 shrink-0" aria-hidden="true" />
            <span>You are currently offline. Live updates and actions will resume when connection returns.</span>
        </div>
    );
};

export default NetworkStatusBanner;
