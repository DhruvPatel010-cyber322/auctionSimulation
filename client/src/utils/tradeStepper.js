import { TRADE_MODES, TRADE_MODE_META } from './tradeProjection.js';
import { toCr } from './formatCurrency.js';

export const TRADE_STEPS = {
    PARTNER_AND_MODE: 1,
    PLAYERS: 2,
    PURSE: 3,
    REVIEW: 4
};

const STEP_LABELS = {
    [TRADE_STEPS.PARTNER_AND_MODE]: 'Partner',
    [TRADE_STEPS.PLAYERS]: 'Players',
    [TRADE_STEPS.PURSE]: 'Purse',
    [TRADE_STEPS.REVIEW]: 'Review'
};

export function getVisibleTradeSteps(tradeMode) {
    if (tradeMode === TRADE_MODES.EXCHANGE) {
        return [TRADE_STEPS.PARTNER_AND_MODE, TRADE_STEPS.PLAYERS, TRADE_STEPS.REVIEW];
    }
    return [TRADE_STEPS.PARTNER_AND_MODE, TRADE_STEPS.PLAYERS, TRADE_STEPS.PURSE, TRADE_STEPS.REVIEW];
}

export function getStepLabel(step) {
    return STEP_LABELS[step] || '';
}

export function getNextTradeStep(currentStep, tradeMode) {
    const visible = getVisibleTradeSteps(tradeMode);
    const idx = visible.indexOf(currentStep);
    if (idx === -1) return visible[0];
    return idx < visible.length - 1 ? visible[idx + 1] : visible[visible.length - 1];
}

export function getPrevTradeStep(currentStep, tradeMode) {
    const visible = getVisibleTradeSteps(tradeMode);
    const idx = visible.indexOf(currentStep);
    if (idx <= 0) return visible[0];
    return visible[idx - 1];
}

export function canAdvanceTradeStep(step, state = {}) {
    const {
        selectedTargetTeam = null,
        tradeMode = TRADE_MODES.EXCHANGE,
        offerPlayers = [],
        requestPlayers = [],
        payerSide = 'NONE',
        purseAmount = ''
    } = state;

    if (step === TRADE_STEPS.PARTNER_AND_MODE) {
        if (!selectedTargetTeam) {
            return { ok: false, message: 'Select a franchise partner to continue.' };
        }
        return { ok: true, message: '' };
    }

    if (step === TRADE_STEPS.PLAYERS) {
        if (tradeMode === TRADE_MODES.BUY && requestPlayers.length === 0) {
            return { ok: false, message: `Select at least one player from ${selectedTargetTeam?.code || 'partner'} to buy.` };
        }
        if (tradeMode === TRADE_MODES.SELL && offerPlayers.length === 0) {
            return { ok: false, message: 'Select at least one player from your squad to sell.' };
        }
        if (
            (tradeMode === TRADE_MODES.EXCHANGE || tradeMode === TRADE_MODES.EXCHANGE_WITH_PURSE) &&
            (offerPlayers.length === 0 || requestPlayers.length === 0)
        ) {
            return { ok: false, message: 'Select at least one player from both franchises for a swap.' };
        }
        return { ok: true, message: '' };
    }

    if (step === TRADE_STEPS.PURSE) {
        if (tradeMode === TRADE_MODES.EXCHANGE) return { ok: true, message: '' };
        const amt = Number(purseAmount);
        if (!Number.isFinite(amt) || amt <= 0) {
            return { ok: false, message: 'Enter a purse amount greater than 0 Cr.' };
        }
        if (tradeMode === TRADE_MODES.EXCHANGE_WITH_PURSE && payerSide === 'NONE') {
            return { ok: false, message: 'Select which franchise pays the purse adjustment.' };
        }
        return { ok: true, message: '' };
    }

    return { ok: true, message: '' };
}

export function buildTradeStepSummary(step, state = {}) {
    const {
        selectedTargetTeam = null,
        tradeMode = TRADE_MODES.EXCHANGE,
        myTeamCode = '',
        offerPlayers = [],
        requestPlayers = [],
        payerSide = 'NONE',
        purseAmount = ''
    } = state;

    const modeLabel = TRADE_MODE_META.find((m) => m.id === tradeMode)?.shortLabel || tradeMode;

    if (step === TRADE_STEPS.PARTNER_AND_MODE) {
        if (!selectedTargetTeam) return 'Not selected';
        return `${selectedTargetTeam.code} · ${modeLabel}`;
    }

    if (step === TRADE_STEPS.PLAYERS) {
        if (tradeMode === TRADE_MODES.BUY) {
            return `Buy ${requestPlayers.length} from ${selectedTargetTeam?.code || 'partner'}`;
        }
        if (tradeMode === TRADE_MODES.SELL) {
            return `Sell ${offerPlayers.length} from ${myTeamCode || 'you'}`;
        }
        return `Send ${offerPlayers.length} · Receive ${requestPlayers.length}`;
    }

    if (step === TRADE_STEPS.PURSE) {
        if (tradeMode === TRADE_MODES.EXCHANGE) return 'No purse delta';
        const amt = Number(purseAmount);
        if (!Number.isFinite(amt) || amt <= 0) return 'Amount pending';
        const payer =
            tradeMode === TRADE_MODES.BUY
                ? myTeamCode
                : tradeMode === TRADE_MODES.SELL
                ? selectedTargetTeam?.code
                : payerSide === 'SENDER'
                ? myTeamCode
                : selectedTargetTeam?.code;
        return `${payer || 'Team'} pays ₹${toCr(amt)} Cr`;
    }

    return 'Review & Confirm';
}
