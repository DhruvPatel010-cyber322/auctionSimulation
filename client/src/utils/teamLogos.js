export const IPL_TEAM_LOGOS = {
    RCB: 'https://documents.iplt20.com/ipl/RCB/Logos/Logooutline/RCBoutline.png',
    CSK: 'https://documents.iplt20.com/ipl/CSK/logos/Logooutline/CSKoutline.png',
    MI: 'https://documents.iplt20.com/ipl/MI/Logos/Logooutline/MIoutline.png',
    KKR: 'https://documents.iplt20.com/ipl/KKR/Logos/Logooutline/KKRoutline.png',
    SRH: 'https://documents.iplt20.com/ipl/SRH/Logos/Logooutline/SRHoutline.png',
    DC: 'https://documents.iplt20.com/ipl/DC/Logos/LogoOutline/DCoutline.png',
    PBKS: 'https://documents.iplt20.com/ipl/PBKS/Logos/Logooutline/PBKSoutline.png',
    RR: 'https://documents.iplt20.com/ipl/RR/Logos/Logooutline/RRoutline.png',
    LSG: 'https://documents.iplt20.com/ipl/LSG/Logos/Logooutline/LSGoutline.png',
    GT: 'https://documents.iplt20.com/ipl/GT/Logos/Logooutline/GToutline.png'
};

/**
 * Normalizes a team object or string into its uppercase IPL franchise code (e.g. 'RCB').
 */
export function normalizeTeamCode(teamOrCode) {
    if (!teamOrCode) return '';
    if (typeof teamOrCode === 'string') return teamOrCode.trim().toUpperCase();
    return String(teamOrCode.code || teamOrCode.id || teamOrCode.teamCode || '').trim().toUpperCase();
}

/**
 * Resolves a team logo URL using an explicit logo first, then the canonical IPL franchise map.
 */
export function getTeamLogo(teamOrCode, explicitLogo = null) {
    const direct =
        typeof explicitLogo === 'string'
            ? explicitLogo.trim()
            : typeof teamOrCode === 'object' && typeof teamOrCode?.logo === 'string'
              ? teamOrCode.logo.trim()
              : '';
    if (direct) return direct;
    const code = normalizeTeamCode(teamOrCode);
    return IPL_TEAM_LOGOS[code] || null;
}
