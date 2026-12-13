/**
 * Shared client error normalization, Firebase Google auth mapping,
 * bounded safe-read retry, and post-auth destination resolution.
 */

const SENSITIVE_PATTERN = /(mongodb\+srv:\/\/|-----BEGIN\s+[A-Z ]*PRIVATE KEY-----|Bearer\s+[A-Za-z0-9\-_.]+)/i;

export function sanitizeUserMessage(message, fallback = 'An unexpected error occurred. Please try again.') {
    if (!message || typeof message !== 'string') return fallback;
    const trimmed = message.trim();
    if (!trimmed) return fallback;
    if (SENSITIVE_PATTERN.test(trimmed) || trimmed.length > 320 || /\n\s+at\s+/.test(trimmed)) {
        return fallback;
    }
    return trimmed;
}

export function extractApiError(error, fallbackMessage = 'Request failed. Please try again.') {
    const isOffline =
        typeof navigator !== 'undefined' &&
        navigator.onLine === false;

    const status = error?.response?.status ?? null;
    const data = error?.response?.data && typeof error.response.data === 'object' ? error.response.data : {};
    const code = data.code || error?.code || null;
    const fieldErrors = data.fieldErrors && typeof data.fieldErrors === 'object' ? data.fieldErrors : {};
    const requestId = data.requestId || error?.response?.headers?.['x-request-id'] || null;

    const isTimeout =
        code === 'ECONNABORTED' ||
        code === 'ETIMEDOUT' ||
        /timeout|exceeded/i.test(String(error?.message || ''));

    const isNetworkError = !error?.response && !isTimeout;
    const isServerUnavailable = status === 502 || status === 503 || status === 504;
    const isRateLimited = status === 429;
    const isUnauthorized = status === 401;
    const isForbidden = status === 403;
    const isConflict = status === 409;

    let message = data.message;
    if (!message) {
        if (isOffline) {
            message = 'You appear to be offline. Check your internet connection and try again.';
        } else if (isTimeout) {
            message = 'The server took too long to respond (it may be waking up). Please try again.';
        } else if (isNetworkError) {
            message = 'Unable to reach the server. Check your connection or try again shortly.';
        } else if (isServerUnavailable) {
            message = 'The server is temporarily unavailable or restarting. Please try again in a few seconds.';
        } else if (isRateLimited) {
            message = 'Too many requests. Please wait a moment before trying again.';
        } else if (isUnauthorized) {
            message = 'Your session could not be verified or has expired. Please sign in again.';
        } else if (isForbidden) {
            message = 'You do not have permission to perform this action.';
        } else if (status >= 500) {
            message = 'An internal server error occurred. Please try again.';
        } else {
            message = fallbackMessage;
        }
    }

    return {
        status,
        code,
        message: sanitizeUserMessage(message, fallbackMessage),
        fieldErrors,
        requestId,
        isOffline,
        isTimeout,
        isNetworkError,
        isServerUnavailable,
        isRateLimited,
        isUnauthorized,
        isForbidden,
        isConflict
    };
}

export function mapFirebaseAuthError(error) {
    const code = String(error?.code || '').trim();
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;

    if (isOffline || code === 'auth/network-request-failed') {
        return {
            code: code || 'auth/network-request-failed',
            message: 'Network unavailable while verifying your Google account. Check your connection and retry.',
            suggestRedirect: false,
            isUserCancelled: false,
            canRetry: true
        };
    }

    switch (code) {
        case 'auth/popup-blocked':
            return {
                code,
                message: 'Your browser blocked the Google sign-in popup. Switching or retrying with redirect sign-in may work better.',
                suggestRedirect: true,
                isUserCancelled: false,
                canRetry: true
            };
        case 'auth/popup-closed-by-user':
            return {
                code,
                message: 'Google sign-in window closed before completing authentication. If your mobile browser blocked returning from Google, try Redirect Sign-In below.',
                suggestRedirect: true,
                isUserCancelled: true,
                canRetry: true
            };
        case 'auth/cancelled-popup-request':
            return {
                code,
                message: 'Google authentication was cancelled before completion. Please try again.',
                suggestRedirect: true,
                isUserCancelled: true,
                canRetry: true
            };
        case 'auth/unauthorized-domain':
            return {
                code,
                message: 'This website domain is not yet authorized in Firebase Authentication. Contact the administrator.',
                suggestRedirect: false,
                isUserCancelled: false,
                canRetry: false
            };
        case 'auth/operation-not-supported-in-this-environment':
            return {
                code,
                message: 'Popup sign-in is not supported in this mobile or PWA browser context. Use Redirect Sign-In instead.',
                suggestRedirect: true,
                isUserCancelled: false,
                canRetry: true
            };
        case 'auth/account-exists-with-different-credential':
            return {
                code,
                message: 'An account already exists with this email using a different sign-in method.',
                suggestRedirect: false,
                isUserCancelled: false,
                canRetry: true
            };
        case 'auth/user-token-expired':
        case 'auth/id-token-expired':
        case 'auth/invalid-credential':
            return {
                code,
                message: 'Your Google verification token is invalid or expired. Please sign in again.',
                suggestRedirect: false,
                isUserCancelled: false,
                canRetry: true
            };
        case 'auth/too-many-requests':
            return {
                code,
                message: 'Too many authentication attempts. Please wait a few minutes and try again.',
                suggestRedirect: false,
                isUserCancelled: false,
                canRetry: true
            };
        default:
            return {
                code: code || 'auth/unexpected-error',
                message: sanitizeUserMessage(
                    error?.message,
                    'Unexpected Google authentication failure. Please retry or use Email & Password.'
                ),
                suggestRedirect: true,
                isUserCancelled: false,
                canRetry: true
            };
    }
}

export function isTransientReadError(error) {
    const status = error?.response?.status;
    if (status === 502 || status === 503 || status === 504) return true;
    // Do not auto-retry after a full 45s client timeout; let the user trigger Retry cleanly
    if (error?.code === 'ECONNABORTED' || error?.code === 'ETIMEDOUT') return false;
    return !error?.response && (typeof navigator === 'undefined' || navigator.onLine !== false);
}

/**
 * Retries idempotent GET/read requests with bounded backoff (Render cold starts / transient drops).
 * Never pass non-idempotent mutations (bids, trades, creates, finalizations) to this helper.
 */
export async function retryReadOperation(fn, { retries = 2, delayMs = 700, signal = null } = {}) {
    let lastError = null;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
        if (signal?.aborted) {
            throw new DOMException('Request aborted', 'AbortError');
        }
        try {
            return await fn();
        } catch (err) {
            lastError = err;
            if (err?.name === 'AbortError' || err?.code === 'ERR_CANCELED') {
                throw err;
            }
            if (attempt < retries && isTransientReadError(err)) {
                await new Promise((resolve) => setTimeout(resolve, delayMs * (attempt + 1)));
                continue;
            }
            throw err;
        }
    }
    throw lastError;
}

/**
 * Resolves post-login destination while preserving authorized deep links and preventing loops.
 */
export function resolvePostAuthDestination({ user = null, fromPath = null } = {}) {
    const isAdmin = String(user?.role || '').toLowerCase() === 'admin';
    const defaultDest = isAdmin ? '/admin' : '/main-menu';

    if (!fromPath || typeof fromPath !== 'string') return defaultDest;
    const normalized = fromPath.trim();
    if (!normalized.startsWith('/') || normalized.startsWith('//')) return defaultDest;
    if (
        normalized === '/' ||
        normalized.startsWith('/email-login') ||
        normalized.startsWith('/login')
    ) {
        return defaultDest;
    }
    if (!isAdmin && normalized.startsWith('/admin')) {
        return '/main-menu';
    }
    return normalized;
}
