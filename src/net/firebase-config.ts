import type { FirebaseWebConfig } from './nearby-firebase';

/**
 * Public Firebase web-app config for the "gamoria-in" project (the "Gamoria Web" app).
 * These values identify the project to the Firebase SDK; they are not secrets.
 * Access is controlled by the Firestore security rules (firebase/kite-nearby.rules).
 * Never put a service-account / Admin SDK key in the app.
 */
export const FIREBASE_CONFIG: FirebaseWebConfig = {
  apiKey: 'AIzaSyDVL0qDmvwOJWcR86Ldo4itsWAK30Mn6j8',
  authDomain: 'gamoria-in.firebaseapp.com',
  projectId: 'gamoria-in',
  appId: '1:407509394137:web:b583161949c9ba75d3d4c8',
  messagingSenderId: '407509394137',
  storageBucket: 'gamoria-in.firebasestorage.app',
};
