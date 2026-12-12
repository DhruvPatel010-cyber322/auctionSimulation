export const PLAYER_SETS = {
    0: 'Marquee Players',
    1: 'Batsmen',
    2: 'Fast Bowlers',
    3: 'Spin Bowlers',
    4: 'Wicket Keepers',
    5: 'All Rounders',
    6: 'Uncapped Batsmen',
    7: 'Uncapped Fast Bowlers',
    8: 'Uncapped Spin Bowlers',
    9: 'Uncapped Wicket Keepers',
    10: 'Uncapped All Rounders'
};

export const SET_ORDER = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

export function getSetName(setNumber) {
    if (setNumber === null || setNumber === undefined) return 'Unknown Set';
    const num = Number(setNumber);
    return PLAYER_SETS[num] || `Set ${num}`;
}

export function getEffectivePlayerSet(ctx, doc) {
    if (!doc) return 1;
    if (ctx?.isSeasonOne) {
        return Number(doc.set ?? 1);
    }
    return Number(
        doc.seasonSet ??
        doc.globalPlayerId?.set ??
        doc.masterPlayerId?.set ??
        doc.set ??
        1
    );
}
