import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import RouteFallback from './RouteFallback';
import { PageErrorState } from './FormFeedback';
import {
    buildSeasonSelectUrl,
    buildTeamLobbyUrl,
    clearLastSeasonHint,
    isSeasonOptionalRestorePath,
    isSeasonRequiredPath,
    readLastSeasonHint,
    saveReturnTo
} from '../utils/seasonSession';

/**
 * Centralized season-context guard for participant routes under MainLayout.
 * - Valid season-scoped JWT (`user.seasonId`): renders immediately with zero extra calls.
 * - Missing `user.seasonId` on season-required routes: validates per-user hint (or sole active
 *   assigned season) strictly via backend POST /api/v2/auth/seasons/restore-session before
 *   mounting children or opening gameplay WebSockets.
 * - Optional restore routes (/rules, /player-points): render immediately and silently hydrate
 *   season context in the background when a hint exists.
 * - Account routes (/profile): skip restoration entirely.
 */
const RequireSeasonContext = () => {
    const location = useLocation();
    const navigate = useNavigate();
    const { user, loading: authLoading, restoreSeasonSession } = useAuth();

    const needsSeason = isSeasonRequiredPath(location.pathname);
    const wantsOptionalRestore = isSeasonOptionalRestorePath(location.pathname);
    const hasSeasonId = Boolean(user?.seasonId);
    const userId = user?.userId || user?._id || null;
    const role = user?.role || 'user';
    const currentPath = `${location.pathname}${location.search || ''}${location.hash || ''}`;

    const [restoreError, setRestoreError] = useState('');
    const [restoring, setRestoring] = useState(false);
    const [attemptNonce, setAttemptNonce] = useState(0);
    const attemptedKeyRef = useRef(null);

    const runRestore = useCallback(async ({ isBackground = false } = {}) => {
        if (!userId) return;
        const hintSeasonId = readLastSeasonHint(userId, { role });

        if (!isBackground) {
            setRestoring(true);
            setRestoreError('');
        }

        const result = await restoreSeasonSession(hintSeasonId);

        if (result?.cancelled) return;

        if (result?.success) {
            if (!isBackground) {
                setRestoring(false);
            }
            return;
        }

        if (isBackground) {
            if (result?.code === 'SEASON_UNAUTHORIZED' || result?.code === 'SEASON_NOT_FOUND') {
                clearLastSeasonHint(userId);
            }
            return;
        }

        if (result?.code === 'TEAM_SELECTION_REQUIRED' && result?.seasonId) {
            saveReturnTo(currentPath, role);
            navigate(buildTeamLobbyUrl(result.seasonId, currentPath, role), { replace: true });
            return;
        }

        if (
            result?.code === 'SEASON_SELECTION_REQUIRED' ||
            result?.code === 'SEASON_UNAUTHORIZED' ||
            result?.code === 'SEASON_NOT_FOUND' ||
            result?.code === 'SEASON_HINT_INVALID'
        ) {
            clearLastSeasonHint(userId);
            saveReturnTo(currentPath, role);
            navigate(buildSeasonSelectUrl(currentPath, role), { replace: true });
            return;
        }

        if (result?.isUnauthorized) {
            return;
        }

        // Network / 5xx / cold-start failure: never expose raw "seasonId is required" text
        setRestoreError(
            result?.message || 'Unable to verify your active season right now. Please retry or choose a tournament.'
        );
        setRestoring(false);
    }, [userId, role, currentPath, restoreSeasonSession, navigate]);

    useEffect(() => {
        if (authLoading || !userId || hasSeasonId) {
            attemptedKeyRef.current = null;
            return;
        }

        if (needsSeason) {
            const key = `req:${userId}:${attemptNonce}`;
            if (attemptedKeyRef.current === key) return;
            attemptedKeyRef.current = key;
            const tid = setTimeout(() => {
                runRestore({ isBackground: false });
            }, 0);
            return () => clearTimeout(tid);
        }

        if (wantsOptionalRestore) {
            const hint = readLastSeasonHint(userId, { role });
            if (!hint) return;
            const key = `opt:${userId}:${hint}`;
            if (attemptedKeyRef.current === key) return;
            attemptedKeyRef.current = key;
            const tid = setTimeout(() => {
                runRestore({ isBackground: true });
            }, 0);
            return () => clearTimeout(tid);
        }
    }, [authLoading, userId, role, hasSeasonId, needsSeason, wantsOptionalRestore, attemptNonce, runRestore]);

    if (authLoading) {
        return <RouteFallback label="Restoring session..." />;
    }

    if (!user) {
        return <Navigate to="/email-login" state={{ from: location }} replace />;
    }

    if (needsSeason && !hasSeasonId) {
        if (restoreError && !restoring) {
            return (
                <div className="min-h-[60vh] flex items-center justify-center p-4 bg-gray-50">
                    <div className="max-w-lg w-full space-y-3">
                        <PageErrorState
                            title="Could not restore your season"
                            message={restoreError}
                            onRetry={() => {
                                attemptedKeyRef.current = null;
                                setAttemptNonce((n) => n + 1);
                            }}
                            retrying={restoring}
                        />
                        <div className="text-center">
                            <button
                                type="button"
                                onClick={() => {
                                    saveReturnTo(currentPath, role);
                                    navigate(buildSeasonSelectUrl(currentPath, role), { replace: true });
                                }}
                                className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold"
                            >
                                Select Tournament &amp; Season
                            </button>
                        </div>
                    </div>
                </div>
            );
        }
        return <RouteFallback label="Restoring your season..." />;
    }

    return <Outlet />;
};

export default RequireSeasonContext;
