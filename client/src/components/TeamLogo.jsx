import React, { useState } from 'react';
import { getTeamLogo, normalizeTeamCode } from '../utils/teamLogos';
import { cn } from '../lib/utils';

const TeamLogo = ({
    team = null,
    code = '',
    src = null,
    alt = '',
    className = 'w-10 h-10 object-contain',
    fallbackClassName = 'text-xs font-bold text-gray-500',
    fallbackStyle = undefined,
    fallbackContent = null
}) => {
    const resolvedCode = normalizeTeamCode(code || team);
    const resolvedSrc = getTeamLogo(team || resolvedCode, src);
    const [failedSrc, setFailedSrc] = useState(null);

    if (!resolvedSrc || failedSrc === resolvedSrc) {
        return (
            <span
                className={cn('inline-flex items-center justify-center uppercase select-none', fallbackClassName)}
                style={fallbackStyle}
            >
                {fallbackContent ?? (resolvedCode || '?')}
            </span>
        );
    }

    return (
        <img
            src={resolvedSrc}
            alt={alt || resolvedCode || 'Team Logo'}
            className={className}
            onError={() => setFailedSrc(resolvedSrc)}
        />
    );
};

export default TeamLogo;
