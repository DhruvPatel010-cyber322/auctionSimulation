import React from 'react';

const RETRY_PREFIX = 'lazy_chunk_retry:';

/**
 * Pure helper to determine whether a failed dynamic import should trigger a single reload
 * (without browser globals required, enabling unit testing).
 */
export function resolveLazyRetryAction({ error, key = 'default', alreadyRetried = false }) {
    const msg = String(error?.message || '');
    const isChunkFailure =
        /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module|Importing a module script failed/i.test(msg) ||
        error?.name === 'ChunkLoadError';

    return {
        shouldReload: Boolean(isChunkFailure && !alreadyRetried),
        storageKey: `${RETRY_PREFIX}${key}`
    };
}

/**
 * Wraps React.lazy with automatic single-shot page reload recovery if an outdated
 * chunk manifest fails to fetch after a deployment, preventing blank error screens.
 */
export function lazyWithRetry(importFn, chunkKey = 'route') {
    return React.lazy(async () => {
        const storageKey = `${RETRY_PREFIX}${chunkKey}`;
        try {
            const mod = await importFn();
            if (typeof window !== 'undefined' && window.sessionStorage) {
                window.sessionStorage.removeItem(storageKey);
            }
            return mod;
        } catch (error) {
            const alreadyRetried =
                typeof window !== 'undefined' &&
                Boolean(window.sessionStorage?.getItem(storageKey));

            const decision = resolveLazyRetryAction({
                error,
                key: chunkKey,
                alreadyRetried
            });

            if (decision.shouldReload && typeof window !== 'undefined') {
                try {
                    window.sessionStorage?.setItem(storageKey, '1');
                    window.location.reload();
                } catch {
                    // Fall through to ErrorBoundary if reload cannot proceed
                }
            }
            throw error;
        }
    });
}
