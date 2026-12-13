export const TEAMS = [
    {
        id: 'rcb',
        name: 'Royal Challengers Bengaluru',
        password: 'rcb',
        logo: 'https://documents.iplt20.com/ipl/RCB/Logos/Logooutline/RCBoutline.png',
        color: 'from-red-600 to-black', // Keep for backward compat if needed, but new UI uses specific hex
        primaryColor: '#D71920',
        secondaryColor: '#000000',
        textColor: '#FFFFFF',
        budget: 1200000000
    },
    {
        id: 'csk',
        name: 'Chennai Super Kings',
        password: 'csk',
        logo: 'https://documents.iplt20.com/ipl/CSK/logos/Logooutline/CSKoutline.png',
        color: 'from-yellow-500 to-yellow-600',
        primaryColor: '#F9CD05',
        secondaryColor: '#0081C8',
        textColor: '#1A1A1A',
        budget: 1200000000
    },
    {
        id: 'mi',
        name: 'Mumbai Indians',
        password: 'mi',
        logo: 'https://documents.iplt20.com/ipl/MI/Logos/Logooutline/MIoutline.png',
        color: 'from-blue-600 to-blue-800',
        primaryColor: '#004BA0',
        secondaryColor: '#D1AB3E',
        textColor: '#FFFFFF',
        budget: 1200000000
    },
    {
        id: 'kkr',
        name: 'Kolkata Knight Riders',
        password: 'kkr',
        logo: 'https://documents.iplt20.com/ipl/KKR/Logos/Logooutline/KKRoutline.png',
        color: 'from-purple-700 to-black',
        primaryColor: '#3A225D',
        secondaryColor: '#F5C542',
        textColor: '#FFFFFF',
        budget: 1200000000
    },
    {
        id: 'srh',
        name: 'Sunrisers Hyderabad',
        password: 'srh',
        logo: 'https://documents.iplt20.com/ipl/SRH/Logos/Logooutline/SRHoutline.png',
        color: 'from-orange-500 to-orange-700',
        primaryColor: '#F26522',
        secondaryColor: '#000000',
        textColor: '#FFFFFF',
        budget: 1200000000
    },
    {
        id: 'dc',
        name: 'Delhi Capitals',
        password: 'dc',
        logo: 'https://documents.iplt20.com/ipl/DC/Logos/LogoOutline/DCoutline.png',
        color: 'from-blue-500 to-red-500',
        primaryColor: '#17479E',
        secondaryColor: '#E4002B',
        textColor: '#FFFFFF',
        budget: 1200000000
    },
    {
        id: 'pbks',
        name: 'Punjab Kings',
        password: 'pbks',
        logo: 'https://documents.iplt20.com/ipl/PBKS/Logos/Logooutline/PBKSoutline.png',
        color: 'from-red-600 to-gray-200',
        // PBKS not in list, using safe default similar to DC/RCB or generic
        primaryColor: '#DD1F2D',
        secondaryColor: '#D7D8DA',
        textColor: '#FFFFFF',
        budget: 1200000000
    },
    {
        id: 'rr',
        name: 'Rajasthan Royals',
        password: 'rr',
        logo: 'https://documents.iplt20.com/ipl/RR/Logos/Logooutline/RRoutline.png',
        color: 'from-pink-500 to-blue-900',
        primaryColor: '#EA1A85',
        secondaryColor: '#254AA5',
        textColor: '#FFFFFF',
        budget: 1200000000
    },
    {
        id: 'lsg',
        name: 'Lucknow Super Giants',
        password: 'lsg',
        logo: 'https://documents.iplt20.com/ipl/LSG/Logos/Logooutline/LSGoutline.png',
        color: 'from-cyan-400 to-blue-600',
        primaryColor: '#DA291C',
        secondaryColor: '#00B5E2',
        textColor: '#FFFFFF',
        budget: 1200000000
    },
    {
        id: 'gt',
        name: 'Gujarat Titans',
        password: 'gt',
        logo: 'https://documents.iplt20.com/ipl/GT/Logos/Logooutline/GToutline.png',
        color: 'from-slate-700 to-yellow-400',
        primaryColor: '#1C1C1C',
        secondaryColor: '#C5A24A',
        textColor: '#FFFFFF',
        budget: 1200000000
    },
];

export const TEAM_LOGO_BY_CODE = TEAMS.reduce((acc, team) => {
    const code = String(team.id || '').trim().toUpperCase();
    if (code && team.logo) {
        acc[code] = team.logo;
    }
    return acc;
}, {});

/**
 * Resolves the canonical IPL logo URL when an explicit team logo is absent.
 */
export function resolveTeamLogo(teamCode, explicitLogo = null) {
    const trimmed = typeof explicitLogo === 'string' ? explicitLogo.trim() : '';
    if (trimmed) return trimmed;
    const code = String(teamCode || '').trim().toUpperCase();
    return TEAM_LOGO_BY_CODE[code] || null;
}
