/**
 * Nearby Players over Firebase: anonymous sign-in + two Firestore collections.
 *
 *   kiteNearby/{uid}   one presence document per player, filed under a ~2 km
 *                      cell and refreshed every 30 s; removed when sharing stops.
 *   kiteInbox/{auto}   challenge / decline messages, deleted once read.
 *
 * The security rules that guard these (firebase/kite-nearby.rules) also check
 * the position is snapped to the ~220 m grid, so a modified app can't publish
 * a precise location.
 *
 * Loaded on demand: players who never turn the feature on never download Firebase.
 */
import { cleanMsg, cleanProfile, type NearbyMsg, type NearbyProfile, type NearbyTransport, type PublishedProfile } from './nearby';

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

const PRESENCE_TTL_MS = 10 * 60 * 1000;
const INBOX_TTL_MS = 60 * 60 * 1000;

export async function firebaseTransport(config: FirebaseWebConfig, emulator?: EmulatorOpts): Promise<NearbyTransport> {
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
  const uid = user.uid;

  // Long-polling auto-detection helps inside Android WebViews and behind strict proxies.
  const db = fs.initializeFirestore(app, { experimentalAutoDetectLongPolling: true });
  if (emulator) fs.connectFirestoreEmulator(db, emulator.firestore.host, emulator.firestore.port);
  const meRef = fs.doc(db, 'kiteNearby', uid);

  let watchKey = '';
  let unwatch: (() => void) | null = null;
  let published = false;
  const expires = (ms: number) => fs.Timestamp.fromMillis(Date.now() + ms);

  const t: NearbyTransport = {
    id: uid,
    onPresence: () => {},
    onMessage: () => {},
    setPresence(me: PublishedProfile | null, watch: string[]) {
      if (me) {
        published = true;
        void fs
          .setDoc(meRef, {
            cell: me.cell,
            name: me.name,
            avatar: me.avatar,
            rank: me.rank,
            kite: me.kite,
            lat: me.lat,
            lng: me.lng,
            at: fs.serverTimestamp(),
            expireAt: expires(PRESENCE_TTL_MS),
          })
          .catch((e) => console.warn('nearby: publish failed', e));
      } else if (published) {
        published = false;
        void fs.deleteDoc(meRef).catch(() => undefined);
      }
      const key = [...watch].sort().join(',');
      if (key === watchKey) return;
      watchKey = key;
      unwatch?.();
      unwatch = null;
      if (!watch.length) return t.onPresence([]);
      const q = fs.query(fs.collection(db, 'kiteNearby'), fs.where('cell', 'in', watch.slice(0, 10)));
      unwatch = fs.onSnapshot(
        q,
        (snap) => {
          const list: NearbyProfile[] = [];
          snap.forEach((d) => {
            const v = d.data({ serverTimestamps: 'estimate' });
            const p = cleanProfile({ ...v, id: d.id, at: v.at?.toMillis?.() ?? 0 });
            if (p) list.push(p);
          });
          t.onPresence(list);
        },
        (e) => console.warn('nearby: watch failed', e),
      );
    },
    send(m: NearbyMsg) {
      const base = { to: m.to, fromUid: uid, code: m.code, at: fs.serverTimestamp(), expireAt: expires(INBOX_TTL_MS) };
      const data =
        m.t === 'challenge'
          ? { ...base, t: 'challenge', p: { name: m.from.name, avatar: m.from.avatar, rank: m.from.rank, kite: m.from.kite, lat: m.from.lat, lng: m.from.lng } }
          : { ...base, t: 'decline', busy: !!m.busy };
      void fs.addDoc(fs.collection(db, 'kiteInbox'), data).catch((e) => console.warn('nearby: send failed', e));
    },
    close() {
      unwatch?.();
      unwatch = null;
      stopInbox();
      if (published) void fs.deleteDoc(meRef).catch(() => undefined);
      published = false;
    },
  };

  // Our inbox: deliver each message, then delete it.
  const stopInbox = fs.onSnapshot(
    fs.query(fs.collection(db, 'kiteInbox'), fs.where('to', '==', uid)),
    (snap) => {
      for (const ch of snap.docChanges()) {
        if (ch.type !== 'added') continue;
        const v = ch.doc.data({ serverTimestamps: 'estimate' });
        const raw =
          v.t === 'challenge'
            ? { t: 'challenge', to: v.to, code: v.code, from: { ...(v.p ?? {}), id: v.fromUid, at: v.at?.toMillis?.() ?? Date.now() } }
            : { t: 'decline', to: v.to, from: v.fromUid, code: v.code, busy: v.busy };
        const msg = cleanMsg(raw);
        // Skip anything older than 2 minutes (e.g. left over from a past session).
        const age = Date.now() - (v.at?.toMillis?.() ?? Date.now());
        if (msg && age < 120_000) t.onMessage(msg);
        void fs.deleteDoc(ch.doc.ref).catch(() => undefined);
      }
    },
    (e) => console.warn('nearby: inbox failed', e),
  );

  return t;
}
