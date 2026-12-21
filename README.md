# GameYudhh · AR Kite Battle

**Fly · Fight · Collect.** A browser-first AR kite game. Fly a virtual kite in your real sky through the phone camera, or play without a camera in a 2D sky. You control it with your fingertips.

This is the MVP from the BRD (Appendix A), built as an installable web app (PWA) so it runs on Android, iPhone and desktop with no app-store install.

## Play

```bash
npm install
npm run dev        # http://localhost:5173 (use the "Network" URL on your phone)
```

On a phone, the camera only works over **HTTPS**. The easiest way to get HTTPS is GitHub Pages (see [Deploy](#deploy)). `npm run dev` on localhost works for desktop testing.

| Control | Touch | Fingertip tracking (camera) | Keyboard |
|---|---|---|---|
| Steer | Drag anywhere: the kite follows your finger | Point your index finger | Arrows / WASD |
| Jump (tug the string) | Tap, or flick or swipe up | Flick the fingertip up | Space |
| Boost | Hold 🚀 | n/a | Shift |
| Cut (duels) | CUT button | Pinch thumb + index finger | C |
| Power-ups | Shield / Speed / Magnet buttons | n/a | 1 / 2 / 3 |

## Modes

- **📷 AR Camera:** the rear camera shows your real sky. An on-device scene analyser finds sky, clouds, trees, buildings and ground. Coins only spawn in open sky, and kites fly *behind* trees and buildings (occlusion). Turn your phone to look around (gyroscope "motion look"). If there isn't enough sky, the game asks you to point at the sky and pauses spawning, or you can switch to 2D.
- **🌤️ No Camera (2D):** a drawn sky with a city skyline, the same scoring and the same progression.
- **☝️ Fingertip tracking** (Settings): MediaPipe Hand Landmarker runs on-device. In AR mode it uses the rear camera, so you hold your hand in front of the phone. In 2D mode it uses the front camera.

## Levels

1. **Sky Training:** learn to jump and steer, collect 10 coins.
2. **Wind Challenge:** gusty, simulated wind; collect 20 coins in 90 s. Power-ups appear.
3. **Kite Battle:** a string duel against a bot. When the strings cross, the faster pull "saws" the other string; CUT gives a burst, and Shield blocks it.
4. **GPS City Challenge:** a free map (MapLibre + OpenStreetMap). The game finds named public parks near you through the OSM Overpass API, or you pick a city (Mumbai, Delhi, Ahmedabad, Jaipur, Bengaluru). Fly at 3 places. A real check-in, when GPS puts you inside the park, pays 2× coins. A virtual visit always works.
5. **Multiplayer Tournament:** 3 duels in a row against stronger rivals, then the winner screen, rewards and Share Victory.

Also included: kite shop (5 kites with different stats), coins, gems, XP, stars, badges, profile, leaderboard, settings, a shareable score card image, and offline support (service worker).

## Free / open tech used

| Need | Used | Cost |
|---|---|---|
| Map rendering | [MapLibre GL JS](https://maplibre.org/) | Free, open source |
| Map tiles | [OpenFreeMap](https://openfreemap.org/) vector tiles, falling back to OSM raster tiles | Free, no API key |
| Parks / play zones | [OpenStreetMap](https://www.openstreetmap.org/copyright) via the Overpass API | Free |
| Hand / fingertip tracking | [MediaPipe Tasks Vision](https://developers.google.com/edge/mediapipe) (on-device) | Free |
| Camera | `getUserMedia` | Built into the browser |
| Rendering, physics, AI | Custom Canvas 2D engine (this repo) | n/a |

OpenStreetMap attribution is shown on the map, as its licence requires. For heavy production traffic, host your own tiles or use a paid OSM tile provider. The public OSM tile server has a fair-use policy.

## Privacy and safety (BRD §14)

- Camera frames are analysed on the device and are never uploaded or stored.
- Location is used only when you tap **Use My Location**. It is never shown to other players.
- Rewards are only placed in OSM parks. The game never asks you to visit roads, rooftops or private property, and never asks you to chase birds. The kite fight is entirely virtual.
- Pause is always available, and the game pauses automatically when the app goes to the background.

## Project layout

```
src/
  main.ts            screens & flow (splash → sign-in → home → kite → camera → scan → play → results)
  data.ts            kites, bots, level definitions
  storage.ts         local save data, stars, unlocks
  audio.ts           synthesised sound effects and music
  game/engine.ts     game loop, input, spawning, duels, AR compositing, HUD feed
  game/physics.ts    deterministic kite physics (wind, lift, drag, string constraint, jump)
  game/duel.ts       string-crossing and cut rules (pure functions)
  game/wind.ts       seeded wind field
  game/render.ts     kite, coin, sky and skyline drawing
  ar/camera.ts       camera helpers
  ar/scene.ts        sky / cloud / tree / building / ground segmentation heuristic
  input/hand.ts      MediaPipe fingertip tracking (point, flick, pinch)
  map/zones.ts       cities, parks, distance, GPS check-in rules, Overpass parsing
  map/mapview.ts     MapLibre map with zones and the player marker
tests/game.test.ts   unit tests (physics, duel, scene, zones, saves)
```

```bash
npm test           # unit tests
npm run build      # type-check + production build into dist/
```

## Deploy

`.github/workflows/pages.yml` tests, builds and publishes to GitHub Pages on every push to `main` (and to the current development branch). In the repo, go to **Settings → Pages → Source: GitHub Actions**, then open the Pages URL on your phone.

## Not in this MVP yet (needs a backend or native app)

- **Real-time online multiplayer and friend invites.** Opponents are bots for now. The duel rules are pure, deterministic functions (`game/duel.ts`), ready to run server-side.
- **Google / Apple / phone sign-in, online leaderboards, server-side reward validation** (BRD FR-001, AC-07). Progress is currently saved in the browser.
- **World-tracked AR with depth (ARCore / ARKit) and geospatial anchors.** The browser version uses camera overlay, gyroscope look and colour-based sky segmentation. The BRD recommends Unity AR Foundation for full native AR.
- **Bird detection and ML segmentation models.** The current sky detector is a fast heuristic.
