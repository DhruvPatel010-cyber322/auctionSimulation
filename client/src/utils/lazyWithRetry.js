import React from 'react';

const RETRY_PREFIX = 'lazy_chunk_retry:';
const RELOAD_COOLDOWN_MS = 15000;
const TRANSIENT_RETRY_DELAYS_MS = [150, 350];

/**
 * Checks whether an error came from a failed dynamic route chunk import / stale manifest.
 */
export function isChunkLoadError(error) {
    const msg = String(error?.message || '');
    return (
        error?.name === 'ChunkLoadError' ||
        /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS|Expected a JavaScript/i.test(
            msg
        )
    );
}

/**
 * Pure helper to determine whether a failed dynamic import should trigger a reload
 * (with cooldown protection to prevent infinite reload loops across deployments).
 */
export function resolveLazyRetryAction({
    error,
    key = 'default',
    alreadyRetried = false,
    lastReloadAt = null,
    now = Date.now(),
    cooldownMs = RELOAD_COOLDOWN_MS
}) {
    const isChunkFailure = isChunkLoadError(error);
    const inCooldown =
        Boolean(alreadyRetried) ||
        (Number.isFinite(Number(lastReloadAt)) && Number(lastReloadAt) > 0 && now - Number(lastReloadAt) < cooldownMs);

    return {
        shouldReload: Boolean(isChunkFailure && !inCooldown),
        isChunkFailure,
        storageKey: `${RETRY_PREFIX}${key}`
    };
}

/**
 * Attempts a single cooldown-guarded page reload to recover from stale deployment manifests.
 */
export function triggerSafeChunkReload(chunkKey = 'route', error = { name: 'ChunkLoadError', message: 'ChunkLoadError' }) {
    if (typeof window === 'undefined') return false;
    const storageKey = `${RETRY_PREFIX}${chunkKey}`;
    const rawLast = window.sessionStorage?.getItem(storageKey);
    const parsedLast = rawLast && rawLast !== '1' ? Number(rawLast) : null;
    const alreadyRetried = rawLast === '1';

    const decision = resolveLazyRetryAction({
        error,
        key: chunkKey,
        alreadyRetried,
        lastReloadAt: parsedLast,
        now: Date.now()
    });

    if (decision.shouldReload) {
        try {
            window.sessionStorage?.setItem(storageKey, String(Date.now()));
            window.location.reload();
            return true;
        } catch {
            return false;
        }
    }
    return false;
}

/**
 * Wraps React.lazy with quick in-memory transient retries followed by cooldown-guarded
 * reload recovery if an outdated chunk manifest fails after a deployment.
 */
export function lazyWithRetry(importFn, chunkKey = 'route') {
    const storageKey = `${RETRY_PREFIX}${chunkKey}`;

    const load = async () => {
        let lastError = null;

        for (let attempt = 0; attempt <= TRANSIENT_RETRY_DELAYS_MS.length; attempt += 1) {
            try {
                const mod = await importFn();
                if (typeof window !== 'undefined' && window.sessionStorage) {
                    window.sessionStorage.removeItem(storageKey);
                }
                return mod;
            } catch (error) {
                lastError = error;
                const delay = TRANSIENT_RETRY_DELAYS_MS[attempt];
                if (delay !== undefined && isChunkLoadError(error)) {
                    await new Promise((resolve) => setTimeout(resolve, delay));
                    continue;
                }
                break;
            }
        }

        // Reset cached React.lazy promise so ErrorBoundary "Retry" can re-attempt importFn()
        LazyComponent = React.lazy(load);
        triggerSafeChunkReload(chunkKey, lastError);
        throw lastError;
    };

    let LazyComponent = React.lazy(load);

    return function RetryableLazyComponent(props) {
        return React.createElement(LazyComponent, props);
    };
}
