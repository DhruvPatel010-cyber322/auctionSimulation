/**
 * Reusable graceful shutdown orchestrator for backend HTTP, Socket.IO, timers, and DB connections.
 * Designed for dependency injection so automated unit tests can verify exact idempotency and ordering
 * without opening real network ports or external databases.
 */
export function createGracefulShutdown({
    stopAuctionCheckLoop,
    stopAllLivePointsSync,
    io = null,
    httpServer = null,
    disconnectMainDb = null,
    closeDream11Db = null,
    timeoutMs = 10000,
    logger = console,
    exitFn = null
} = {}) {
    let shutdownPromise = null;

    const closeServerAsync = (srv) => {
        if (!srv || typeof srv.close !== 'function') return Promise.resolve();
        // If httpServer was never started listening, resolve immediately
        if (srv.listening === false) return Promise.resolve();
        return new Promise((resolve) => {
            try {
                srv.close(() => resolve());
            } catch {
                resolve();
            }
        });
    };

    const closeIoAsync = (ioObj) => {
        if (!ioObj || typeof ioObj.close !== 'function') return Promise.resolve();
        return new Promise((resolve) => {
            try {
                ioObj.close(() => resolve());
            } catch {
                resolve();
            }
        });
    };

    return async function shutdown(signal = 'SIGTERM') {
        if (shutdownPromise) {
            return shutdownPromise;
        }

        shutdownPromise = (async () => {
            logger.log?.(`[Shutdown] Received ${signal}; initiating graceful shutdown...`);
            let forceTimer = null;
            if (typeof exitFn === 'function' && timeoutMs > 0) {
                forceTimer = setTimeout(() => {
                    logger.error?.(`[Shutdown] Timeout (${timeoutMs}ms) reached; forcing exit.`);
                    exitFn(1);
                }, timeoutMs);
                forceTimer.unref?.();
            }

            try {
                // 1. Stop new timer expirations & sync jobs (persisted deadlines remain recoverable in DB)
                if (typeof stopAuctionCheckLoop === 'function') {
                    stopAuctionCheckLoop();
                }
                if (typeof stopAllLivePointsSync === 'function') {
                    await stopAllLivePointsSync({ skipDbStatus: true, shuttingDown: true });
                }

                // 2. Close Socket.IO and HTTP server cleanly
                await closeIoAsync(io);
                await closeServerAsync(httpServer);

                // 3. Close MongoDB connections cleanly after active work settles
                await Promise.allSettled([
                    typeof disconnectMainDb === 'function' ? disconnectMainDb() : Promise.resolve(),
                    typeof closeDream11Db === 'function' ? closeDream11Db() : Promise.resolve()
                ]);

                logger.log?.(`[Shutdown] Clean shutdown complete (${signal}).`);
            } finally {
                if (forceTimer) clearTimeout(forceTimer);
            }

            if (typeof exitFn === 'function') {
                exitFn(0);
            }
            return { ok: true, signal };
        })();

        return shutdownPromise;
    };
}
