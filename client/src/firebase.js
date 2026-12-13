import { initializeApp } from 'firebase/app';
import {
    getAuth,
    setPersistence,
    browserLocalPersistence,
    browserSessionPersistence,
    inMemoryPersistence,
    GoogleAuthProvider
} from 'firebase/auth';

const firebaseConfig = {
    apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
    authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
    projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
    storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
    messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
    appId: import.meta.env.VITE_FIREBASE_APP_ID
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);

// Prefer durable local persistence across mobile redirect hops, with graceful fallbacks
// for iOS Safari / restricted PWA environments where IndexedDB or session storage is limited.
export const firebasePersistenceReady = (async () => {
    const candidates = [browserLocalPersistence, browserSessionPersistence, inMemoryPersistence];
    for (const persistence of candidates) {
        try {
            await setPersistence(auth, persistence);
            return persistence;
        } catch {
            // Try next fallback persistence mode
        }
    }
    return null;
})();

export function createGoogleAuthProvider() {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    return provider;
}
