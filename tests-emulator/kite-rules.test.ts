/**
 * Security-rule tests for Nearby Players, run against the Firestore emulator:
 *   npm run test:rules
 * RULES_FILE may point at a full rules file that includes firebase/kite-nearby.rules
 * (to check the merge with an existing project's rules); otherwise the snippet is
 * wrapped on its own.
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { Timestamp, addDoc, collection, deleteDoc, doc, getDoc, getDocs, query, serverTimestamp, setDoc, where } from 'firebase/firestore';

const rules =
  process.env.RULES_FILE
    ? readFileSync(process.env.RULES_FILE, 'utf8')
    : `rules_version = '2';\nservice cloud.firestore {\n  match /databases/{database}/documents {\n${readFileSync('firebase/kite-nearby.rules', 'utf8')}\n  }\n}\n`;

let env: RulesTestEnvironment;
const later = (min: number) => Timestamp.fromMillis(Date.now() + min * 60_000);
const presence = (over: Record<string, unknown> = {}) => ({
  cell: '953:3643', name: 'Asha', avatar: '🦁', rank: 3, kite: 'Rainbow Patang',
  lat: 19.076, lng: 72.878, at: serverTimestamp(), expireAt: later(10), ...over,
});
const challenge = (to: string, from: string, over: Record<string, unknown> = {}) => ({
  t: 'challenge', to, fromUid: from, code: 'ABCDE', at: serverTimestamp(), expireAt: later(60),
  p: { name: 'Asha', avatar: '🦁', rank: 3, kite: 'Rainbow Patang', lat: 19.076, lng: 72.878 }, ...over,
});

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-kite-rules', firestore: { rules, host: '127.0.0.1', port: 8080 } });
});
afterAll(() => env?.cleanup());
beforeEach(() => env.clearFirestore());

describe('kiteNearby', () => {
  it('lets a signed-in player publish their own snapped presence', async () => {
    const db = env.authenticatedContext('asha').firestore();
    await assertSucceeds(setDoc(doc(db, 'kiteNearby/asha'), presence()));
    await assertSucceeds(setDoc(doc(db, 'kiteNearby/asha'), presence({ lat: 19.078 })));
    await assertSucceeds(deleteDoc(doc(db, 'kiteNearby/asha')));
  });
  it('rejects precise positions, other players\' documents and bad fields', async () => {
    const db = env.authenticatedContext('asha').firestore();
    await assertFails(setDoc(doc(db, 'kiteNearby/asha'), presence({ lat: 19.07612 })));
    await assertFails(setDoc(doc(db, 'kiteNearby/ravi'), presence()));
    await assertFails(setDoc(doc(db, 'kiteNearby/asha'), presence({ name: 'x'.repeat(17) })));
    await assertFails(setDoc(doc(db, 'kiteNearby/asha'), presence({ phone: '123' })));
    await assertFails(setDoc(doc(db, 'kiteNearby/asha'), presence({ rank: 500 })));
    await assertFails(setDoc(doc(db, 'kiteNearby/asha'), presence({ at: Timestamp.fromMillis(0) })));
    await assertFails(setDoc(doc(db, 'kiteNearby/asha'), presence({ expireAt: later(600) })));
    await assertFails(setDoc(doc(env.unauthenticatedContext().firestore(), 'kiteNearby/asha'), presence()));
  });
  it('only signed-in players can look for nearby players', async () => {
    await env.withSecurityRulesDisabled((c) => setDoc(doc(c.firestore(), 'kiteNearby/ravi'), { ...presence(), at: Timestamp.now() }));
    const q = (db: ReturnType<RulesTestEnvironment['unauthenticatedContext']>['firestore'] extends () => infer D ? D : never) =>
      getDocs(query(collection(db, 'kiteNearby'), where('cell', 'in', ['953:3643', '953:3644'])));
    await assertSucceeds(q(env.authenticatedContext('asha').firestore()));
    await assertFails(q(env.unauthenticatedContext().firestore()));
  });
});

describe('kiteInbox', () => {
  const bothSharing = () =>
    env.withSecurityRulesDisabled(async (c) => {
      await setDoc(doc(c.firestore(), 'kiteNearby/asha'), { ...presence(), at: Timestamp.now() });
      await setDoc(doc(c.firestore(), 'kiteNearby/ravi'), { ...presence({ name: 'Ravi' }), at: Timestamp.now() });
    });

  it('lets a sharing player challenge another sharing player, and only those two can read it', async () => {
    await bothSharing();
    const asha = env.authenticatedContext('asha').firestore();
    const ref = await assertSucceeds(addDoc(collection(asha, 'kiteInbox'), challenge('ravi', 'asha')));
    const ravi = env.authenticatedContext('ravi').firestore();
    await assertSucceeds(getDocs(query(collection(ravi, 'kiteInbox'), where('to', '==', 'ravi'))));
    await assertFails(getDoc(doc(env.authenticatedContext('mallory').firestore(), 'kiteInbox', ref.id)));
    await assertFails(getDocs(query(collection(env.authenticatedContext('mallory').firestore(), 'kiteInbox'), where('to', '==', 'ravi'))));
    await assertSucceeds(addDoc(collection(ravi, 'kiteInbox'), { t: 'decline', to: 'asha', fromUid: 'ravi', code: 'ABCDE', busy: false, at: serverTimestamp(), expireAt: later(60) }));
    await assertSucceeds(deleteDoc(doc(ravi, 'kiteInbox', ref.id)));
  });
  it('blocks forged senders, bad codes, extra fields and challenges to people who are not sharing', async () => {
    await bothSharing();
    const asha = env.authenticatedContext('asha').firestore();
    await assertFails(addDoc(collection(asha, 'kiteInbox'), challenge('ravi', 'ravi')));
    await assertFails(addDoc(collection(asha, 'kiteInbox'), challenge('ravi', 'asha', { code: 'abc' })));
    await assertFails(addDoc(collection(asha, 'kiteInbox'), challenge('ravi', 'asha', { link: 'http://x' })));
    await assertFails(addDoc(collection(asha, 'kiteInbox'), challenge('ravi', 'asha', { p: { name: 'A', avatar: '🦁', rank: 1, kite: 'K', lat: 19.07612, lng: 72.878 } })));
    await assertFails(addDoc(collection(asha, 'kiteInbox'), challenge('nobody', 'asha')));
    await assertFails(addDoc(collection(env.authenticatedContext('stranger').firestore(), 'kiteInbox'), challenge('ravi', 'stranger')));
  });
});

describe('kiteCatches', () => {
  const win = () => Math.floor(Date.now() / 600_000);
  const caught = (w = win(), over: Record<string, unknown> = {}) => ({
    cell: '951:3641', win: w, at: serverTimestamp(), expireAt: Timestamp.fromMillis((w + 1) * 600_000 + 300_000), ...over,
  });
  const id = (w = win(), c = 'w_19_109518_-30259') => `kiteCatches/${c}_${w}`;
  it('the first catcher wins; nobody can claim, change or delete it after', async () => {
    const asha = env.authenticatedContext('asha').firestore();
    const ravi = env.authenticatedContext('ravi').firestore();
    await assertSucceeds(setDoc(doc(asha, id()), caught()));
    await assertFails(setDoc(doc(ravi, id()), caught()));
    await assertFails(setDoc(doc(asha, id()), caught()));
    await assertFails(deleteDoc(doc(asha, id())));
    // Everyone signed in sees that it's gone.
    await assertSucceeds(getDocs(query(collection(ravi, 'kiteCatches'), where('cell', 'in', ['951:3641']))));
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), id())));
  });
  it('only accepts current kites, with no extra data', async () => {
    const db = env.authenticatedContext('asha').firestore();
    await assertFails(setDoc(doc(db, id(win() + 1)), caught(win() + 1)));
    await assertFails(setDoc(doc(db, id(win() - 5)), caught(win() - 5)));
    await assertFails(setDoc(doc(db, id(win(), 'w_19_1_2')), caught(win() - 1)));
    await assertFails(setDoc(doc(db, 'kiteCatches/hello'), caught()));
    await assertFails(setDoc(doc(db, id(win(), 'w_19_5_6')), caught(win(), { by: 'asha' })));
    await assertFails(setDoc(doc(db, id(win(), 'w_19_5_7')), caught(win(), { cell: 'near the park' })));
    await assertFails(setDoc(doc(db, id(win(), 'w_19_5_8')), caught(win(), { expireAt: later(600) })));
    await assertFails(setDoc(doc(db, id(win(), 'w_19_5_9')), caught(win(), { at: Timestamp.fromMillis(0) })));
    await assertFails(setDoc(doc(env.unauthenticatedContext().firestore(), id(win(), 'w_19_5_10')), caught()));
  });
});
