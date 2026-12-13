import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { getAdminParentTournamentsOverview } from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { extractApiError, retryReadOperation } from '../../utils/errorHandling';

const AdminContext = createContext(null);

export const useAdminContext = () => {
    const ctx = useContext(AdminContext);
    if (!ctx) {
        throw new Error('useAdminContext must be used within AdminProvider');
    }
    return ctx;
};

/**
 * Provides real Parent Tournament -> Child Season selection state across the Admin shell.
 * Reads `res.tournaments` from GET /api/v2/auth/admin/parent-tournaments.
 * Never fabricates placeholder data, and never equates parentTournamentId with seasonId.
 */
export const AdminProvider = ({ children }) => {
    const { user } = useAuth();
    const location = useLocation();

    const [parentTournaments, setParentTournaments] = useState([]);
    const [autoMatchStatus, setAutoMatchStatus] = useState(null);
    const [selectedParentId, setSelectedParentIdState] = useState(
        () => sessionStorage.getItem('admin_selected_parent_id') || ''
    );
    const [selectedSeasonId, setSelectedSeasonIdState] = useState(
        () => sessionStorage.getItem('admin_selected_season_id') || ''
    );
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');

    const refreshContext = useCallback(
        async (includeMatchStatus = true) => {
            if (!user || user.role !== 'admin') return;
            setLoading(true);
            setError('');
            try {
                const res = await retryReadOperation(() => getAdminParentTournamentsOverview(includeMatchStatus));
                const parents = Array.isArray(res?.tournaments) ? res.tournaments : [];
                setParentTournaments(parents);
                if (res?.autoMatchStatus !== undefined) {
                    setAutoMatchStatus(res.autoMatchStatus);
                }
            } catch (err) {
                setError(extractApiError(err, 'Failed to load tournament context').message);
            } finally {
                setLoading(false);
            }
        },
        [user]
    );

    useEffect(() => {
        refreshContext(true);
    }, [refreshContext]);

    // Sync selection with explicit route params when visiting /admin/tournaments/:id/seasons or /admin/seasons/:id
    useEffect(() => {
        if (parentTournaments.length === 0) return;

        // 1. Parent's seasons directory: /admin/tournaments/:id/seasons
        const parentSeasonsMatch = location.pathname.match(/^\/admin\/tournaments\/([^/]+)\/seasons\/?$/);
        if (parentSeasonsMatch) {
            const routeParentId = parentSeasonsMatch[1];
            const foundParent = parentTournaments.find((p) => String(p._id) === String(routeParentId));
            if (foundParent) {
                if (String(selectedParentId) !== String(foundParent._id)) {
                    setSelectedParentIdState(String(foundParent._id));
                    sessionStorage.setItem('admin_selected_parent_id', String(foundParent._id));
                }
                const seasons = foundParent.seasons || [];
                const currentSeasonValid = seasons.some((s) => String(s._id) === String(selectedSeasonId));
                if (!currentSeasonValid) {
                    const firstSeasonId = seasons[0]?._id ? String(seasons[0]._id) : '';
                    if (firstSeasonId !== selectedSeasonId) {
                        setSelectedSeasonIdState(firstSeasonId);
                        if (firstSeasonId) {
                            sessionStorage.setItem('admin_selected_season_id', firstSeasonId);
                        } else {
                            sessionStorage.removeItem('admin_selected_season_id');
                        }
                    }
                }
            }
            return;
        }

        // 2. Child season workspace: /admin/seasons/:id OR /admin/tournaments/:id/season
        const seasonWorkspaceMatch =
            location.pathname.match(/^\/admin\/seasons\/([^/]+)\/?$/) ||
            location.pathname.match(/^\/admin\/tournaments\/([^/]+)\/season\/?$/);
        if (seasonWorkspaceMatch) {
            const routeSeasonId = seasonWorkspaceMatch[1];
            for (const p of parentTournaments) {
                const foundSeason = (p.seasons || []).find((s) => String(s._id) === String(routeSeasonId));
                if (foundSeason) {
                    if (String(selectedParentId) !== String(p._id)) {
                        setSelectedParentIdState(String(p._id));
                        sessionStorage.setItem('admin_selected_parent_id', String(p._id));
                    }
                    if (String(selectedSeasonId) !== String(foundSeason._id)) {
                        setSelectedSeasonIdState(String(foundSeason._id));
                        sessionStorage.setItem('admin_selected_season_id', String(foundSeason._id));
                    }
                    return;
                }
            }
        }

        // 3. Validate current selection on other routes; clear/replace invalid child season cleanly
        const validParent =
            parentTournaments.find((p) => String(p._id) === String(selectedParentId)) || parentTournaments[0];
        if (validParent && String(validParent._id) !== String(selectedParentId)) {
            setSelectedParentIdState(String(validParent._id));
            sessionStorage.setItem('admin_selected_parent_id', String(validParent._id));
        }

        const seasons = validParent?.seasons || [];
        const validSeason = seasons.find((s) => String(s._id) === String(selectedSeasonId)) || seasons[0] || null;
        if (validSeason && String(validSeason._id) !== String(selectedSeasonId)) {
            setSelectedSeasonIdState(String(validSeason._id));
            sessionStorage.setItem('admin_selected_season_id', String(validSeason._id));
        } else if (!validSeason && selectedSeasonId) {
            setSelectedSeasonIdState('');
            sessionStorage.removeItem('admin_selected_season_id');
        }
    }, [location.pathname, parentTournaments, selectedParentId, selectedSeasonId]);

    const setSelectedParentId = useCallback(
        (parentId) => {
            const nextId = parentId ? String(parentId) : '';
            setSelectedParentIdState(nextId);
            if (nextId) {
                sessionStorage.setItem('admin_selected_parent_id', nextId);
            } else {
                sessionStorage.removeItem('admin_selected_parent_id');
            }
            // Never retain a child season belonging to the previous parent
            const parent = parentTournaments.find((p) => String(p._id) === nextId);
            const firstSeasonId = parent?.seasons?.[0]?._id ? String(parent.seasons[0]._id) : '';
            setSelectedSeasonIdState(firstSeasonId);
            if (firstSeasonId) {
                sessionStorage.setItem('admin_selected_season_id', firstSeasonId);
            } else {
                sessionStorage.removeItem('admin_selected_season_id');
            }
            return { parentId: nextId, seasonId: firstSeasonId };
        },
        [parentTournaments]
    );

    const setSelectedSeasonId = useCallback((seasonId) => {
        const nextId = seasonId ? String(seasonId) : '';
        setSelectedSeasonIdState(nextId);
        if (nextId) {
            sessionStorage.setItem('admin_selected_season_id', nextId);
        } else {
            sessionStorage.removeItem('admin_selected_season_id');
        }
        return nextId;
    }, []);

    const selectedParent = useMemo(
        () => parentTournaments.find((p) => String(p._id) === String(selectedParentId)) || null,
        [parentTournaments, selectedParentId]
    );

    const seasonsForParent = useMemo(() => selectedParent?.seasons || [], [selectedParent]);

    const selectedSeason = useMemo(
        () => seasonsForParent.find((s) => String(s._id) === String(selectedSeasonId)) || null,
        [seasonsForParent, selectedSeasonId]
    );

    const value = useMemo(
        () => ({
            parentTournaments,
            autoMatchStatus,
            selectedParent,
            selectedParentId,
            seasonsForParent,
            selectedSeason,
            selectedSeasonId,
            setSelectedParentId,
            setSelectedSeasonId,
            loading,
            error,
            refreshContext
        }),
        [
            parentTournaments,
            autoMatchStatus,
            selectedParent,
            selectedParentId,
            seasonsForParent,
            selectedSeason,
            selectedSeasonId,
            setSelectedParentId,
            setSelectedSeasonId,
            loading,
            error,
            refreshContext
        ]
    );

    return <AdminContext.Provider value={value}>{children}</AdminContext.Provider>;
};
