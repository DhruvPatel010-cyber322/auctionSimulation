import { toCr } from './formatCurrency.js';

export const TRADE_MODES = {
    BUY: 'BUY',
    SELL: 'SELL',
    EXCHANGE: 'EXCHANGE',
    EXCHANGE_WITH_PURSE: 'EXCHANGE_WITH_PURSE'
};

export const TRADE_MODE_META = [
    {
        id: TRADE_MODES.BUY,
        title: 'Buy Players',
        subtitle: 'Acquire 1+ player(s) by paying purse funds',
        shortLabel: 'Buy (Cash Only)'
    },
    {
        id: TRADE_MODES.SELL,
        title: 'Sell Players',
        subtitle: 'Transfer 1+ player(s) for purse compensation',
        shortLabel: 'Sell (For Purse)'
    },
    {
        id: TRADE_MODES.EXCHANGE,
        title: 'Player Exchange',
        subtitle: 'Direct swap (1v1 or multi-player, no cash)',
        shortLabel: 'Direct Swap'
    },
    {
        id: TRADE_MODES.EXCHANGE_WITH_PURSE,
        title: 'Players + Purse',
        subtitle: 'Swap players on both sides plus purse delta',
        shortLabel: 'Players + Cash'
    }
];

export function roundCurrency(val) {
    return Math.round(Number(val || 0) * 10000) / 10000;
}

export function formatTradePlayerPrice(player) {
    if (Number(player?.soldPrice) === -1) return 'Traded';
    if (player?.soldPrice == null) return '₹0.00 Cr';
    return `₹${toCr(player.soldPrice)} Cr`;
}

export function inferTradeMode(offerPlayers = [], requestPlayers = [], purseAdjustment = {}) {
    const offerLen = offerPlayers.length;
    const reqLen = requestPlayers.length;
    const amount = Number(purseAdjustment?.amount || 0);
    const payerSide = String(purseAdjustment?.payerSide || 'NONE').toUpperCase();

    if (offerLen === 0 && reqLen > 0) return TRADE_MODES.BUY;
    if (offerLen > 0 && reqLen === 0) return TRADE_MODES.SELL;
    if (offerLen > 0 && reqLen > 0 && amount > 0 && payerSide !== 'NONE') {
        return TRADE_MODES.EXCHANGE_WITH_PURSE;
    }
    return TRADE_MODES.EXCHANGE;
}

export function getTradeStructureLabel(trade) {
    const oLen = (trade?.offerPlayers || []).length;
    const rLen = (trade?.requestPlayers || []).length;
    const pa = trade?.purseAdjustment;
    const hasCash = Boolean(pa && Number(pa.amount) > 0 && pa.payerSide !== 'NONE');

    if (oLen === 0 && rLen > 0) {
        return rLen === 1 ? 'Single-Player Buy' : `${rLen}-Player Buy`;
    }
    if (oLen > 0 && rLen === 0) {
        return oLen === 1 ? 'Single-Player Sale' : `${oLen}-Player Sale`;
    }
    if (oLen === 1 && rLen === 1) {
        return hasCash ? '1v1 + Purse' : '1v1 Swap';
    }
    return hasCash ? `${oLen}v${rLen} + Purse` : `${oLen}v${rLen} Swap`;
}

export function resolveIsPlayerOverseas(player) {
    if (typeof player?.isOverseas === 'boolean') return player.isOverseas;
    const country = String(player?.country || '').trim().toLowerCase();
    if (!country) return false;
    return country !== 'india' && country !== 'ind';
}

export function getTeamTradeRoster(team) {
    if (!team || typeof team !== 'object') return [];
    const primary = Array.isArray(team.playersBought) ? team.playersBought : null;
    const fallback = Array.isArray(team.players) ? team.players : null;
    const source = primary && primary.length > 0 ? primary : fallback && fallback.length > 0 ? fallback : primary || fallback || [];

    const seen = new Set();
    const roster = [];
    for (const p of source) {
        if (!p || typeof p !== 'object' || !p._id) continue;
        const idStr = String(p._id);
        if (seen.has(idStr)) continue;
        seen.add(idStr);
        roster.push({
            ...p,
            isOverseas: resolveIsPlayerOverseas(p)
        });
    }
    return roster;
}

export function normalizePlayerRoleGroup(role = '') {
    const r = String(role || '').toUpperCase();
    if (r.includes('WICKET') || r.includes('WK') || r.includes('KEEPER')) return 'WK';
    if (r.includes('ALL') || r === 'AR') return 'AR';
    if (r.includes('BOWL')) return 'BOWL';
    if (r.includes('BAT')) return 'BAT';
    return 'OTHER';
}

export function filterTradeRoster(roster = [], { search = '', role = 'ALL', nationality = 'ALL' } = {}) {
    const q = String(search || '').trim().toLowerCase();
    return (roster || []).filter((p) => {
        if (q) {
            const hay = `${p.name || ''} ${p.role || ''} ${p.country || ''}`.toLowerCase();
            if (!hay.includes(q)) return false;
        }
        if (role !== 'ALL' && normalizePlayerRoleGroup(p.role) !== role) {
            return false;
        }
        const isOS = resolveIsPlayerOverseas(p);
        if (nationality === 'OVERSEAS' && !isOS) return false;
        if (nationality === 'DOMESTIC' && isOS) return false;
        return true;
    });
}

export function computeClientProjections({
    mode = TRADE_MODES.EXCHANGE,
    senderTeam,
    receiverTeam,
    offeredPlayers = [],
    requestedPlayers = [],
    payerSide = 'NONE',
    purseAmount = 0,
    limits = {}
}) {
    if (!senderTeam || !receiverTeam) return null;

    const rawAmount = purseAmount === '' || purseAmount === null || purseAmount === undefined ? 0 : Number(purseAmount);
    const hasInvalidAmount = !Number.isFinite(rawAmount) || rawAmount < 0;
    const amount = hasInvalidAmount ? 0 : roundCurrency(rawAmount);

    const effectivePayerSide =
        mode === TRADE_MODES.BUY
            ? 'SENDER'
            : mode === TRADE_MODES.SELL
            ? 'RECEIVER'
            : mode === TRADE_MODES.EXCHANGE
            ? 'NONE'
            : payerSide;

    const effectiveAmount = mode === TRADE_MODES.EXCHANGE ? 0 : amount;

    const senderSquad = Number(senderTeam.squadSize ?? senderTeam.playersBought?.length ?? 0);
    const receiverSquad = Number(receiverTeam.squadSize ?? receiverTeam.playersBought?.length ?? 0);
    const senderOS = Number(senderTeam.overseasCount ?? 0);
    const receiverOS = Number(receiverTeam.overseasCount ?? 0);

    const outOS = offeredPlayers.filter((p) => Boolean(p.isOverseas)).length;
    const inOS = requestedPlayers.filter((p) => Boolean(p.isOverseas)).length;

    const senderProjSquad = senderSquad - offeredPlayers.length + requestedPlayers.length;
    const receiverProjSquad = receiverSquad - requestedPlayers.length + offeredPlayers.length;
    const senderProjOS = senderOS - outOS + inOS;
    const receiverProjOS = receiverOS - inOS + outOS;

    const senderPurseDelta =
        effectivePayerSide === 'SENDER'
            ? -effectiveAmount
            : effectivePayerSide === 'RECEIVER'
            ? effectiveAmount
            : 0;
    const receiverPurseDelta = -senderPurseDelta;

    const senderPurse = roundCurrency(senderTeam.remainingPurse ?? 0);
    const receiverPurse = roundCurrency(receiverTeam.remainingPurse ?? 0);
    const senderProjPurse = roundCurrency(senderPurse + senderPurseDelta);
    const receiverProjPurse = roundCurrency(receiverPurse + receiverPurseDelta);

    const errors = [];
    if (String(senderTeam.id || senderTeam._id) === String(receiverTeam.id || receiverTeam._id)) {
        errors.push('Cannot trade with your own franchise.');
    }

    if (offeredPlayers.length === 0 && requestedPlayers.length === 0) {
        errors.push('Select at least one player to trade. Purse-only transfers are not allowed.');
    } else if (mode === TRADE_MODES.BUY) {
        if (offeredPlayers.length > 0) errors.push('Buy mode must not include outgoing players from your team.');
        if (requestedPlayers.length === 0) errors.push(`Select at least one player from ${receiverTeam.code} to buy.`);
        if (hasInvalidAmount || effectiveAmount <= 0) {
            errors.push(`Enter a positive purse offer (in Cr) for ${receiverTeam.code}.`);
        }
    } else if (mode === TRADE_MODES.SELL) {
        if (offeredPlayers.length === 0) errors.push(`Select at least one player from ${senderTeam.code} to sell.`);
        if (requestedPlayers.length > 0) errors.push('Sell mode must not request players from the other team.');
        if (hasInvalidAmount || effectiveAmount <= 0) {
            errors.push(`Enter a positive sale price (in Cr) paid by ${receiverTeam.code}.`);
        }
    } else if (mode === TRADE_MODES.EXCHANGE) {
        if (offeredPlayers.length === 0) errors.push(`Select at least one player from ${senderTeam.code} to offer.`);
        if (requestedPlayers.length === 0) errors.push(`Select at least one player from ${receiverTeam.code} to request.`);
    } else if (mode === TRADE_MODES.EXCHANGE_WITH_PURSE) {
        if (offeredPlayers.length === 0) errors.push(`Select at least one player from ${senderTeam.code} to offer.`);
        if (requestedPlayers.length === 0) errors.push(`Select at least one player from ${receiverTeam.code} to request.`);
        if (hasInvalidAmount || effectiveAmount <= 0) errors.push('Enter a purse adjustment greater than 0 Cr.');
        if (effectivePayerSide === 'NONE') errors.push('Choose which team pays the purse adjustment.');
    }

    if (hasInvalidAmount) {
        errors.push('Purse adjustment must be a valid non-negative number.');
    }

    const maxSquad = limits?.maxSquadSize ?? 25;
    const maxOS = limits?.maxOverseas ?? 8;
    const minSquad = limits?.minSquadSize ?? 0;
    const maxPurseCeiling = limits?.maxPurseCeiling != null ? Number(limits.maxPurseCeiling) : null;

    if (senderProjSquad > maxSquad) errors.push(`${senderTeam.code} exceeds max squad (${senderProjSquad}/${maxSquad}).`);
    if (receiverProjSquad > maxSquad) errors.push(`${receiverTeam.code} exceeds max squad (${receiverProjSquad}/${maxSquad}).`);
    if (minSquad > 0 && senderProjSquad < minSquad) errors.push(`${senderTeam.code} falls below min squad (${senderProjSquad}/${minSquad}).`);
    if (minSquad > 0 && receiverProjSquad < minSquad) errors.push(`${receiverTeam.code} falls below min squad (${receiverProjSquad}/${minSquad}).`);
    if (senderProjOS > maxOS) errors.push(`${senderTeam.code} exceeds overseas limit (${senderProjOS}/${maxOS}).`);
    if (receiverProjOS > maxOS) errors.push(`${receiverTeam.code} exceeds overseas limit (${receiverProjOS}/${maxOS}).`);
    if (senderProjPurse < 0) errors.push(`${senderTeam.code} has insufficient purse (needs ₹${effectiveAmount} Cr).`);
    if (receiverProjPurse < 0) errors.push(`${receiverTeam.code} has insufficient purse (needs ₹${effectiveAmount} Cr).`);
    if (maxPurseCeiling != null && senderProjPurse > maxPurseCeiling) {
        errors.push(`${senderTeam.code} exceeds max purse ceiling (₹${senderProjPurse} Cr > ₹${maxPurseCeiling} Cr).`);
    }
    if (maxPurseCeiling != null && receiverProjPurse > maxPurseCeiling) {
        errors.push(`${receiverTeam.code} exceeds max purse ceiling (₹${receiverProjPurse} Cr > ₹${maxPurseCeiling} Cr).`);
    }

    return {
        effectivePayerSide,
        effectiveAmount,
        sender: {
            code: senderTeam.code,
            currentSquad: senderSquad,
            projectedSquad: senderProjSquad,
            currentOS: senderOS,
            projectedOS: senderProjOS,
            currentPurse: senderPurse,
            projectedPurse: senderProjPurse,
            deltaPurse: senderPurseDelta
        },
        receiver: {
            code: receiverTeam.code,
            currentSquad: receiverSquad,
            projectedSquad: receiverProjSquad,
            currentOS: receiverOS,
            projectedOS: receiverProjOS,
            currentPurse: receiverPurse,
            projectedPurse: receiverProjPurse,
            deltaPurse: receiverPurseDelta
        },
        errors,
        isValid: errors.length === 0
    };
}
