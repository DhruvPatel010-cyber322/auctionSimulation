import React, { useState } from 'react';
import { User } from 'lucide-react';
import { cn } from '../lib/utils';

/**
 * Lightweight player portrait component that preserves official IPL image URLs verbatim.
 * Falls back cleanly to a neutral avatar icon if the URL is missing or fails to load,
 * with fixed container dimensions and lazy/async decoding to prevent layout shifts.
 */
const PlayerAvatar = ({
    src,
    alt = 'Player',
    className = 'w-10 h-10 rounded-full bg-gray-100 border border-gray-200',
    imgClassName = 'w-full h-full object-cover object-top',
    iconClassName = 'text-gray-400',
    iconSize = 18
}) => {
    const [failedSrc, setFailedSrc] = useState(null);
    const hasValidSrc = Boolean(src) && failedSrc !== src;

    return (
        <div
            className={cn(
                'overflow-hidden shrink-0 flex items-center justify-center',
                className
            )}
        >
            {hasValidSrc ? (
                <img
                    src={src}
                    alt={alt}
                    loading="lazy"
                    decoding="async"
                    className={imgClassName}
                    onError={() => setFailedSrc(src)}
                />
            ) : (
                <User size={iconSize} className={iconClassName} aria-hidden="true" />
            )}
        </div>
    );
};

export default PlayerAvatar;
