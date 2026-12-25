/**
 * Pure helpers for normalizing and reconciling franchise assignment state
 * across TournamentTeamSelector and related lobby flows.
 * Never grants permissions — strictly projects authoritative server responses.
 */

export function normalizeFranchiseCode(value) {
    if (value === null || value === undefined) return '';
    return String(value).trim().toUpperCase();
}

export function resolveAssignedTeamState(data = {}) {
    const list = Array.isArray(data?.teams) ? data.teams : [];
    const selectionMode = data?.selectionMode || 'USER_CHOICE';
    const isAdmin = Boolean(data?.isAdmin);
    const joinedUsers = Array.isArray(data?.joinedUsers) ? data.joinedUsers : [];
    const seasonMeta = {
        seasonName: data?.seasonName || (data?.seasonNumber ? `Season ${data.seasonNumber}` : null),
        seasonNumber: data?.seasonNumber ?? null,
        parentTournamentName: data?.parentTournamentName || null
    };

    const normalizedMyCode = normalizeFranchiseCode(data?.myTeamCode);
    if (normalizedMyCode) {
        const matched = list.find(
            (t) => normalizeFranchiseCode(t?.code || t?.id) === normalizedMyCode
        );
        const myAssignedTeam = matched || {
            id: normalizedMyCode.toLowerCase(),
            code: normalizedMyCode,
            name: normalizedMyCode,
            isMyTeam: true,
            isTaken: true
        };
        return {
            teams: list,
            myTeamCode: normalizedMyCode,
            myAssignedTeam,
            assignmentPending: false,
            selectionMode,
            isAdmin,
            joinedUsers,
            seasonMeta
        };
    }

    return {
        teams: list,
        myTeamCode: null,
        myAssignedTeam: null,
        assignmentPending: selectionMode === 'ADMIN_ASSIGN' && !isAdmin,
        selectionMode,
        isAdmin,
        joinedUsers,
        seasonMeta
    };
}

export function shouldPollFranchiseLobby({
    isReadOnly = false,
    initialLoading = false,
    isAdmin = false,
    selectionMode = 'USER_CHOICE',
    assignmentPending = false
} = {}) {
    if (isReadOnly || initialLoading) {
        return { shouldPoll: false, intervalMs: 0 };
    }
    if (assignmentPending || (isAdmin && selectionMode === 'ADMIN_ASSIGN')) {
        return { shouldPoll: true, intervalMs: 3000 };
    }
    return { shouldPoll: true, intervalMs: 5000 };
}

export function applyOptimisticTeamAssignment(teams, joinedUsers, userId, chosenCode) {
    const safeTeams = Array.isArray(teams) ? teams : [];
    const safeUsers = Array.isArray(joinedUsers) ? joinedUsers : [];
    const targetCode = normalizeFranchiseCode(chosenCode);
    if (!userId || !targetCode) {
        return { teams: safeTeams, joinedUsers: safeUsers };
    }

    const targetUser = safeUsers.find((u) => String(u.userId) === String(userId)) || null;
    const prevCode = normalizeFranchiseCode(targetUser?.teamCode);
    const ownerLabel = targetUser?.username || targetUser?.name || null;

    const nextJoinedUsers = safeUsers.map((u) =>
        String(u.userId) === String(userId) ? { ...u, teamCode: targetCode } : u
    );

    const prevStillHeld =
        Boolean(prevCode && prevCode !== targetCode) &&
        nextJoinedUsers.some((u) => normalizeFranchiseCode(u.teamCode) === prevCode);

    const nextTeams = safeTeams.map((t) => {
        const code = normalizeFranchiseCode(t?.code || t?.id);
        if (code === targetCode) {
            return {
                ...t,
                isTaken: true,
                ownerUsername: ownerLabel || t.ownerUsername || null
            };
        }
        if (prevCode && code === prevCode && !prevStillHeld) {
            return {
                ...t,
                isTaken: false,
                ownerUsername: null
            };
        }
        return t;
    });

    return { teams: nextTeams, joinedUsers: nextJoinedUsers };
}
