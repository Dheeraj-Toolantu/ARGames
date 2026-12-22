/**
 * One shared Firebase connection (anonymous sign-in + Firestore) for the
 * features that use it: Nearby Players and shared wild-kite catches.
 * Loaded on demand, so the Firebase SDK is only downloaded when needed.
 */

export interface FirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
  messagingSenderId?: string;
  storageBucket?: string;
}

/** Firestore emulator for automated tests (dev builds only). */
export interface EmulatorOpts {
  firestore: { host: string; port: number };
  auth: string;
}

export type FsModule = typeof import('firebase/firestore');

export interface FbConn {
  uid: string;
  fs: FsModule;
  db: import('firebase/firestore').Firestore;
}

let conn: Promise<FbConn> | null = null;

export function fbConnect(config: FirebaseWebConfig, emulator?: EmulatorOpts): Promise<FbConn> {
  conn ??= open(config, emulator).catch((e) => {
    conn = null; // allow a retry later (e.g. when back online)
    throw e;
  });
  return conn;
}

async function open(config: FirebaseWebConfig, emulator?: EmulatorOpts): Promise<FbConn> {
  const [{ initializeApp, getApps }, authMod, fs] = await Promise.all([import('firebase/app'), import('firebase/auth'), import('firebase/firestore')]);
  // Emulator runs use a demo-* project id, which the emulators keep fully offline.
  const cfg = emulator ? { ...config, projectId: 'demo-kite-rules' } : config;
  const app = getApps().find((a) => a.name === 'kite-nearby') ?? initializeApp(cfg, 'kite-nearby');
  // One anonymous account per install (kept in IndexedDB), so each launch
  // doesn't create a new account in the project.
  const auth = authMod.initializeAuth(app, { persistence: [authMod.indexedDBLocalPersistence, authMod.browserLocalPersistence] });
  if (emulator) authMod.connectAuthEmulator(auth, emulator.auth, { disableWarnings: true });
  await auth.authStateReady();
  const user = auth.currentUser ?? (await authMod.signInAnonymously(auth)).user;
  // Long-polling auto-detection helps inside Android WebViews and behind strict proxies.
  const db = fs.initializeFirestore(app, { experimentalAutoDetectLongPolling: true });
  if (emulator) fs.connectFirestoreEmulator(db, emulator.firestore.host, emulator.firestore.port);
  return { uid: user.uid, fs, db };
}
