/**
 * Authoritative rule definitions matching backend implementations:
 * - Bid increments: server/controllers/auctionController.js
 * - Playing XI rules: server/services/playingXiService.js
 * - Multipliers: server/utils/weekManager.js
 * - Fantasy points: server/point system/fantasy point system.txt
 * - RTM timeouts: server/services/rtmService.js
 */

export const BID_INCREMENT_TIERS = [
    { range: 'Under ₹1.00 Cr', increment: '+₹5 L (₹0.05 Cr)' },
    { range: '₹1.00 Cr – ₹1.99 Cr', increment: '+₹10 L (₹0.10 Cr)' },
    { range: '₹2.00 Cr – ₹4.99 Cr', increment: '+₹20 L (₹0.20 Cr)' },
    { range: '₹5.00 Cr & above', increment: '+₹25 L (₹0.25 Cr)' }
];

export const PLAYING_XI_POSITION_GROUPS = [
    { positions: '1 – 2', label: 'Openers', groups: 'Group 1' },
    { positions: '3 – 8', label: 'Middle Order', groups: 'Groups 2, 3, or 4' },
    { positions: '9 – 11', label: 'Tail / Lower Order', groups: 'Strictly Group 4' }
];

export const BATTING_POINTS = [
    { label: 'Run scored', value: '+1' },
    { label: 'Four bonus', value: '+4' },
    { label: 'Six bonus', value: '+6' },
    { label: '25 runs bonus (highest only)', value: '+4' },
    { label: '50 runs bonus (highest only)', value: '+8' },
    { label: '75 runs bonus (highest only)', value: '+12' },
    { label: '100 runs bonus (highest only)', value: '+16' },
    { label: 'Dismissal for duck (excl. bowlers)', value: '-2', negative: true }
];

export const BOWLING_POINTS = [
    { label: 'Wicket (excl. run-out)', value: '+30' },
    { label: 'Dot ball', value: '+1' },
    { label: 'Maiden over', value: '+12' },
    { label: 'LBW / Bowled bonus', value: '+8' },
    { label: '3-wicket haul', value: '+4' },
    { label: '4-wicket haul', value: '+8' },
    { label: '5-wicket haul', value: '+12' }
];

export const FIELDING_AND_BONUS_POINTS = [
    { label: 'Catch', value: '+8' },
    { label: '3-catch bonus', value: '+4' },
    { label: 'Stumping', value: '+12' },
    { label: 'Run-out (Direct)', value: '+12' },
    { label: 'Run-out (Indirect / multiple)', value: '+6' },
    { label: 'Playing XI appearance', value: '+4' },
    { label: 'Captain multiplier', value: '2×', accent: true },
    { label: 'Vice-Captain multiplier', value: '1.5×', accent: true }
];

export const STRIKE_RATE_POINTS = [
    { range: '170.00 and above', value: '+6', tone: 'pos' },
    { range: '150.00 – 169.99', value: '+4', tone: 'pos' },
    { range: '130.00 – 149.99', value: '+2', tone: 'pos' },
    { range: '70.00 – 129.99', value: '0', tone: 'neutral' },
    { range: '60.00 – 69.99', value: '-2', tone: 'neg' },
    { range: '50.00 – 59.99', value: '-4', tone: 'neg' },
    { range: 'Less than 50.00', value: '-6', tone: 'neg' }
];

export const ECONOMY_RATE_POINTS = [
    { range: 'Less than 5.00', value: '+6', tone: 'pos' },
    { range: '5.00 – 5.99', value: '+4', tone: 'pos' },
    { range: '6.00 – 6.99', value: '+2', tone: 'pos' },
    { range: '7.00 – 9.99', value: '0', tone: 'neutral' },
    { range: '10.00 – 10.99', value: '-2', tone: 'neg' },
    { range: '11.00 – 11.99', value: '-4', tone: 'neg' },
    { range: '12.00 and above', value: '-6', tone: 'neg' }
];

export const RTM_STAGE_RULES = [
    {
        stage: 'Stage 1 · RTM Option',
        actor: 'Former Team',
        action: 'Accept or decline matching the highest bid.',
        timeout: 'Declines RTM; highest bidder wins at original bid (0 RTM used).'
    },
    {
        stage: 'Stage 2 · Counteroffer',
        actor: 'Highest Bidder',
        action: 'Raise by at least the minimum increment, or yield.',
        timeout: 'Yields; former team wins via RTM at original bid (1 RTM used).'
    },
    {
        stage: 'Stage 3 · Final Match',
        actor: 'Former Team',
        action: 'Match the final counteroffer or decline RTM.',
        timeout: 'Declines counter; highest bidder wins at counteroffer (0 RTM used).'
    }
];

export function formatPricingModeName(mode) {
    if (mode === 'PREDEFINED_SLOTS') return 'Predefined Price';
    if (mode === 'PREVIOUS_PRICE') return 'Previous Price';
    return 'Not Configured';
}

export function deriveRulesConfigSummary(auctionPayload = null) {
    const cfg = auctionPayload?.auctionConfig || {};
    const retention = auctionPayload?.retentionConfig || null;
    const seasonNumber = auctionPayload?.seasonNumber ?? null;
    const isLegacySeasonOne = Boolean(auctionPayload?.isDefaultLegacy || seasonNumber === 1);

    return {
        hasLiveConfig: Boolean(auctionPayload),
        seasonName: auctionPayload?.seasonName || null,
        seasonYear: auctionPayload?.seasonYear ?? null,
        seasonNumber,
        isLegacySeasonOne,
        isReadOnly: Boolean(auctionPayload?.isReadOnly),
        defaultPurse: Number(cfg.defaultPurse ?? 120),
        maxSquadSize: Number(cfg.maxSquadSize ?? 25),
        maxOverseas: Number(cfg.maxOverseas ?? 8),
        minSquadSize: cfg.minSquadSize != null && Number(cfg.minSquadSize) > 0 ? Number(cfg.minSquadSize) : null,
        maxPurseCeiling: cfg.maxPurseCeiling != null && Number(cfg.maxPurseCeiling) > 0 ? Number(cfg.maxPurseCeiling) : null,
        bidDuration: Number(auctionPayload?.bidDuration ?? cfg.bidDuration ?? 30),
        transitionDurationSeconds: Number(auctionPayload?.transitionDurationSeconds ?? 5),
        rtmDurationSeconds: Number(auctionPayload?.rtmDurationSeconds ?? 30),
        retentionSupported: !isLegacySeasonOne,
        retentionConfig: retention
            ? {
                maxRetentions: retention.maxRetentions != null ? Number(retention.maxRetentions) : null,
                baseRtmCards: retention.baseRtmCards != null ? Number(retention.baseRtmCards) : null,
                pricingMode: retention.pricingMode || null,
                pricingModeLabel: formatPricingModeName(retention.pricingMode),
                predefinedSlotPrices: Array.isArray(retention.predefinedSlotPrices) ? retention.predefinedSlotPrices : []
            }
            : null
    };
}
