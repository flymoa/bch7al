// Android only for Phase 0.2. Importing this module does not touch Firebase.
import { Platform, TurboModuleRegistry, type TurboModule } from 'react-native';
import { initializePlayIntegrity, type PlayIntegrityBridge } from './app-check-runtime';
import { createSecurityService, type Diagnostic, type SecurityTokens } from './firebase-core';

const service = createSecurityService(async () => {
  // Lazy load native modules: Expo Go, missing config and offline operation
  // must not prevent the local app from opening.
  const { getApp } = await import('@react-native-firebase/app');
  const auth = await import('@react-native-firebase/auth');
  const app = getApp();
  if (app.options.projectId !== 'bch7al-security') throw new Error('unavailable');
  const instance = auth.getAuth(app);

  return {
    currentUser: () => instance.currentUser,
    restoredUser: () => new Promise<NonNullable<typeof instance.currentUser> | null>((resolve, reject) => {
      // Wait for native persisted state rather than assuming null means signed out.
      let unsubscribe: (() => void) | undefined;
      let settled = false;
      const timer = setTimeout(() => {
        settled = true;
        unsubscribe?.();
        reject(new Error('auth'));
      }, 10000);
      try {
        const stop = auth.onAuthStateChanged(instance, user => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          unsubscribe?.();
          resolve(user);
        });
        unsubscribe = stop;
        if (settled) stop();
      } catch {
        clearTimeout(timer);
        reject(new Error('auth'));
      }
    }),
    signIn: async () => (await auth.signInAnonymously(instance)).user,
    idToken: (user: NonNullable<typeof instance.currentUser>, force: boolean) => auth.getIdToken(user, force),
    initializeCheck: async () => {
      // RNFirebase 27.2.0's modular wrapper starts native setup in the background.
      // Use its exact registered Android TurboModule so setup completion and
      // rejection are observable. No debug provider or fallback, ever.
      const native = TurboModuleRegistry.getEnforcing<TurboModule & PlayIntegrityBridge>('NativeRNFBTurboAppCheck');
      return initializePlayIntegrity(native, app.name);
    },
    checkToken: (appCheck: Awaited<ReturnType<typeof initializePlayIntegrity>>, force: boolean) =>
      appCheck.getToken(force),
  };
});

export async function getFirebaseSecurityTokens(forceRefresh = false): Promise<SecurityTokens> {
  if (Platform.OS !== 'android') return { ok: false, reason: 'unsupported' };
  return service.getTokens(forceRefresh);
}

export async function diagnoseFirebaseSecurity(forceRefresh = false): Promise<Diagnostic> {
  if (Platform.OS !== 'android') return { auth: 'unsupported', appCheck: 'unsupported' };
  return service.diagnose(forceRefresh);
}
