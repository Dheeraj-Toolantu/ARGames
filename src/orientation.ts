import { Capacitor } from '@capacitor/core';
import { ScreenOrientation } from '@capacitor/screen-orientation';
import type { ScreenMode } from './storage';

/**
 * Locks the screen to portrait (vertical), landscape, or lets it follow the
 * phone. On Android this uses the Capacitor plugin; in a browser it uses the
 * Screen Orientation API where it is allowed (installed PWA / fullscreen) and
 * otherwise does nothing: the layout works either way.
 */
export async function applyOrientation(mode: ScreenMode): Promise<boolean> {
  try {
    if (Capacitor.isNativePlatform()) {
      if (mode === 'auto') await ScreenOrientation.unlock();
      else await ScreenOrientation.lock({ orientation: mode });
      return true;
    }
    const so = screen.orientation as typeof screen.orientation & { lock?: (o: string) => Promise<void>; unlock?: () => void };
    if (mode === 'auto') so.unlock?.();
    else await so.lock?.(mode);
    return true;
  } catch {
    return false;
  }
}

/** True when the screen is wider than tall right now. */
export const isLandscape = () => window.innerWidth > window.innerHeight;
