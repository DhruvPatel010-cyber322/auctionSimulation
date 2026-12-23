/**
 * Latency-compensated, monotonic clock synchronizer for live auction timers.
 *
 * Uses performance.now() so OS wall-clock adjustments (or skewed mobile clocks)
 * cannot shift countdowns. Prefers the lowest-RTT sample across a bounded rolling
 * window (classic NTP min-RTT selection) to minimize asymmetric network jitter.
 */

const MAX_SAMPLES = 8;
const MAX_SAMPLE_AGE_MS = 120_000;
const DRIFT_RESET_THRESHOLD_MS = 1_500;

let samples = [];
let anchorServerMs = null;
let anchorPerfMs = null;
let lastRttMs = null;
let lastOffsetMs = 0;
let listeners = new Set();

function defaultPerfNow() {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
        return performance.now();
    }
    return Date.now();
}

function notifyListeners() {
    const snapshot = getClockSyncDiagnostics();
    for (const cb of listeners) {
        try {
            cb(snapshot);
        } catch {
            // Listener error must never break clock calibration
        }
    }
}

export function subscribeClockSync(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

/**
 * Records a calibrated round-trip clock sample (from auction:time_sync or REST response).
 */
export function recordClockSample({ clientSentPerfMs, clientRecvPerfMs, serverTimeMs, maxAcceptableRttMs = 4000 }) {
    const sent = Number(clientSentPerfMs);
    const recv = Number(clientRecvPerfMs);
    const srv = Number(serverTimeMs);

    if (!Number.isFinite(sent) || !Number.isFinite(recv) || !Number.isFinite(srv) || recv < sent) {
        return false;
    }

    const rttMs = recv - sent;
    if (rttMs > maxAcceptableRttMs) {
        return false;
    }

    const midpointPerfMs = sent + rttMs / 2;
    const sample = {
        rttMs,
        offsetVsWallMs: srv - Date.now(),
        serverAtMidpointMs: srv,
        midpointPerfMs,
        recordedAtPerfMs: recv
    };

    // Drop stale pre-sleep samples or re-anchor immediately if device monotonic clock paused during backgrounding
    if (anchorServerMs !== null && anchorPerfMs !== null) {
        const predictedSrv = anchorServerMs + (midpointPerfMs - anchorPerfMs);
        if (Math.abs(srv - predictedSrv) > DRIFT_RESET_THRESHOLD_MS) {
            samples = [];
        } else {
            samples = samples.filter((s) => recv - s.recordedAtPerfMs <= MAX_SAMPLE_AGE_MS);
        }
    }

    samples.push(sample);
    if (samples.length > MAX_SAMPLES) {
        samples = samples.slice(-MAX_SAMPLES);
    }

    // Prefer lowest-RTT sample within the rolling window to eliminate network queuing delay bias
    let best = samples[0];
    for (let i = 1; i < samples.length; i += 1) {
        if (samples[i].rttMs < best.rttMs) {
            best = samples[i];
        }
    }

    anchorServerMs = best.serverAtMidpointMs;
    anchorPerfMs = best.midpointPerfMs;
    lastRttMs = Math.round(best.rttMs * 100) / 100;
    lastOffsetMs = Math.round((anchorServerMs + (defaultPerfNow() - anchorPerfMs) - Date.now()) * 100) / 100;
    notifyListeners();
    return true;
}

/**
 * Records a one-way serverTime hint carried by broadcast events (auction:sync / auction:bid_update).
 * Only seeds the clock if no RTT-calibrated sample exists yet so delayed broadcasts cannot degrade
 * a calibrated monotonic clock.
 */
export function recordServerTimeHint(serverTimeMs, perfNow = defaultPerfNow()) {
    const srv = Number(serverTimeMs);
    if (!Number.isFinite(srv) || srv <= 0) return false;
    if (samples.length > 0 && anchorServerMs !== null) {
        return false;
    }
    anchorServerMs = srv;
    anchorPerfMs = perfNow;
    lastOffsetMs = Math.round((srv - Date.now()) * 100) / 100;
    notifyListeners();
    return true;
}

/**
 * Returns current estimated authoritative server epoch time in milliseconds.
 */
export function getServerNowMs(perfNow = defaultPerfNow()) {
    if (anchorServerMs !== null && anchorPerfMs !== null) {
        return anchorServerMs + (perfNow - anchorPerfMs);
    }
    return Date.now();
}

/**
 * Computes authoritative remaining milliseconds until an absolute deadline timestamp.
 */
export function computeRemainingMs(deadline, perfNow = defaultPerfNow()) {
    if (!deadline) return 0;
    const deadlineMs = deadline instanceof Date ? deadline.getTime() : new Date(deadline).getTime();
    if (!Number.isFinite(deadlineMs)) return 0;
    return Math.max(0, deadlineMs - getServerNowMs(perfNow));
}

/**
 * Computes display countdown seconds consistent across devices (0 when expired).
 */
export function computeRemainingSeconds(deadline, perfNow = defaultPerfNow()) {
    const remMs = computeRemainingMs(deadline, perfNow);
    return remMs <= 0 ? 0 : Math.ceil(remMs / 1000);
}

/**
 * Returns diagnostic snapshot for testing and live sync indicators.
 */
export function getClockSyncDiagnostics() {
    return {
        calibrated: samples.length > 0,
        sampleCount: samples.length,
        bestRttMs: lastRttMs,
        offsetMs: lastOffsetMs,
        estimatedServerNowMs: getServerNowMs()
    };
}

/**
 * Resets clock state (intended for tests and logout/session resets).
 */
export function resetClockSync() {
    samples = [];
    anchorServerMs = null;
    anchorPerfMs = null;
    lastRttMs = null;
    lastOffsetMs = 0;
}

/**
 * Performs an RTT-compensated Socket.IO time calibration exchange.
 */
export function syncClockWithSocket(socket, { samplesCount = 3, spacingMs = 100, timeoutMs = 2500 } = {}) {
    if (!socket || typeof socket.emit !== 'function' || !socket.connected) {
        return Promise.resolve(false);
    }

    return new Promise((resolve) => {
        let completed = 0;
        let succeeded = false;
        let done = false;

        const finish = () => {
            if (done) return;
            done = true;
            resolve(succeeded);
        };

        const runOne = () => {
            if (!socket.connected) {
                finish();
                return;
            }
            const sentPerf = defaultPerfNow();
            let settled = false;
            const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                completed += 1;
                if (completed >= samplesCount) finish();
                else setTimeout(runOne, spacingMs);
            }, timeoutMs);

            socket.emit('auction:time_sync', { clientSentAt: Date.now() }, (reply) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                const recvPerf = defaultPerfNow();
                if (reply && Number.isFinite(Number(reply.serverTime))) {
                    const ok = recordClockSample({
                        clientSentPerfMs: sentPerf,
                        clientRecvPerfMs: recvPerf,
                        serverTimeMs: Number(reply.serverTime)
                    });
                    if (ok) succeeded = true;
                }
                completed += 1;
                if (completed >= samplesCount) {
                    finish();
                } else {
                    setTimeout(runOne, spacingMs);
                }
            });
        };

        runOne();
    });
}
