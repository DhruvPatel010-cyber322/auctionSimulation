import toast from 'react-hot-toast';

const RECENT_TOAST_WINDOW_MS = 3500;
const recentMessages = new Map();

function pruneExpired(now) {
    for (const [key, ts] of recentMessages.entries()) {
        if (now - ts >= RECENT_TOAST_WINDOW_MS) {
            recentMessages.delete(key);
        }
    }
}

function shouldEmit(kind, message, dedupKey = null) {
    if (!message) return false;
    const key = dedupKey || `${kind}:${message}`;
    const now = Date.now();
    pruneExpired(now);
    const prev = recentMessages.get(key);
    if (prev && now - prev < RECENT_TOAST_WINDOW_MS) {
        return false;
    }
    recentMessages.set(key, now);
    return true;
}

export const notify = {
    success(message, options = {}) {
        if (!shouldEmit('success', message, options.dedupKey)) return null;
        return toast.success(message, { duration: 3500, ...options });
    },
    error(message, options = {}) {
        if (!shouldEmit('error', message, options.dedupKey)) return null;
        return toast.error(message, { duration: 5500, ...options });
    },
    warning(message, options = {}) {
        if (!shouldEmit('warning', message, options.dedupKey)) return null;
        return toast(message, {
            icon: '⚠️',
            duration: 5000,
            style: { background: '#FFFBEB', color: '#92400E', border: '1px solid #FDE68A' },
            ...options
        });
    },
    info(message, options = {}) {
        if (!shouldEmit('info', message, options.dedupKey)) return null;
        return toast(message, {
            icon: 'ℹ️',
            duration: 3500,
            style: { background: '#EFF6FF', color: '#1E40AF', border: '1px solid #BFDBFE' },
            ...options
        });
    },
    dismiss(id) {
        toast.dismiss(id);
    }
};

export default notify;
