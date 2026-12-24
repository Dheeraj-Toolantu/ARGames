# KiteVerse (AR kite battles, catching and a realistic kite simulator)

**Fly · Fight · Collect.** A location-based AR kite game. Explore a real-world map, find wild kites near you, catch them by flying your own kite in AR and snagging their string with a hook, spin Kite Stops at real landmarks and battle champions at Sky Arenas in real parks.

This is the MVP from the BRD (Appendix A), built as an installable web app (PWA) so it runs on Android, iPhone and desktop with no app-store install.

## Play

```bash
npm install
npm run dev        # http://localhost:5173 (use the "Network" URL on your phone)
```

On a phone, the camera only works over **HTTPS**. The easiest way to get HTTPS is GitHub Pages (see [Deploy](#deploy)). `npm run dev` on localhost works for desktop testing.

The on-screen controls are the same as in the **Realistic Kite Simulator**, so flying in a battle feels like flying a real patang. The size and opacity of the buttons can be changed in Settings. Gamepads work too.

| Control | Touch | Fingertip tracking (camera) | Keyboard | Gamepad |
|---|---|---|---|---|
| ◀ ▶ Turn the nose (the kite flies where its nose points) | Hold the **left or right side** of the sky | Point your index finger | A / D, ← / → | Left stick ↔ / D-pad |
| ⬇ PULL (khench: reel in hard, dart along the nose, saw harder, burns fuel) | Hold **PULL** | n/a | J | X |
| ⬆️ Tug (a sharp jerk that lifts the kite) | A quick **tap** on PULL | Flick the fingertip up | Space | A |
| ⬆ RELEASE (dheel: line pays out, the kite spins freely, saw damage mostly blocked, but you can't saw) | Hold **RELEASE** | n/a | L | LB / LT |
| 🧵 Reel (charkhi): wind the line in or let it out | Spin the **reel**: clockwise winds in. The label shows the metres of line out. | n/a | W / S, ↑ / ↓ | Left stick ↕ / D-pad |
| ✂️ Cut (battles) | A **fresh PULL** (or a sharp RELEASE) while the strings cross and you have an opening | Pinch thumb + index finger | K (or C) | Y |
| 💨 Dive | Point the nose down and **PULL** | n/a | Shift | B |
| Power-up | Power button above RELEASE (offers the most useful one: 🛡️ / ⚡ / 🧲) | n/a | U (or 1 / 2 / 3) | RB |
| 🔥 Astra (battles: 5 s of double-strength string) | **Astra** when it glows | n/a | I | RT |
| 🏃 Run left / right | Hold **◀🏃 / ▶🏃** above PULL | n/a | Q / E | Right stick |
| Pause | ❚❚ | | P / Esc | Start |

Holding PULL also winds a little line in, and holding RELEASE lets line out, just as in the simulator. Pulling with the nose pointing at the ground dives, and can crash the kite.

**Air fuel 💨:** kites fly on air fuel. A full tank lasts about 90 s of flight, or about 30 s of nonstop pulling. It runs down slowly in flight and faster when you pull, tug or dive. Fly through the swirling **blue wind orbs** to refill. With an empty tank the kite loses lift and sinks; after a crash it relaunches with a little emergency fuel. AI rivals need fuel too.

**Battlefield and 360° sky:** each flyer stands on a rooftop terrace (their zone) and can only run along it; flags mark its edges. Flyers move only while you hold a run button (or Q / E, or the right stick); they never walk on their own. Bots step about inside their own zone too.
- **360° Battle Sky** is off by default: the whole battle fits on one screen. You stand in the bottom-left corner and your rival in the bottom-right, so the sky between you stays clear. On a tall (vertical) screen the two of you stand on rooftops just above the buttons. On a wide (horizontal) screen you stand on the ground just inside the two groups of buttons. The screen edges are the walls.
- Turn it on in Settings and the sky goes all the way round (a panorama with landmarks: a temple to the north, a TV tower to the east, a palace to the south, a minaret to the west). Turn your phone, or turn round yourself, to look around. Arrows on the screen edge show where an off-screen kite is.
- In a Friend Battle the room creator's setting is used for both players.

**Your flyer:** the kite flyer on the ground is a shaded, jointed character, not a stick figure. Their look comes from your avatar: hair or a plait, a headscarf, a beard, a cap or a crown, and a skin tone. Arms and legs use two-bone IK, so the hand really holds the string and the feet really stride. The whole body acts out the fight:
- **Flying:** the arm reaches up towards the kite, with the charkhi (spool) at the waist.
- **Pull:** hand-over-hand pulls on the string.
- **Dheel:** the arm goes high and loose while the spool spins out.
- **Tug:** a jerk above the head.
- **Attack (strike):** a lunge with the string yanked back.
- **Guard (a strike is coming):** a crouch, leaning away, with the free arm raised.
- **Dodge:** ducking low with the string whipped out to the side.
- **Hit:** a flinch.

**Running with the string:** hold ◀🏃 / ▶🏃 (Q / E) to run.
- The string drags the kite after you.
- Running **away** from the kite tightens the string and makes extra wind over the sail, so the kite climbs (a launch run).
- Running **towards** it lets the line go slack, so the kite sinks and falls back downwind.
- Rivals' flyers run the same way, under the same physics, inside their own zone.
- In the 360° sky the camera frames your kite and your flyer together. A tag on the bottom edge points to a flyer who is off screen.

**Status strip:** time, damage, wind, air fuel and string tension sit in one slim strip at the top: one row on a wide screen, two on a tall one. Kites never fly up behind it. Any status chip, tip or message that a kite passes behind turns see-through, and the round-start tip steps aside while a combat call (strike, dodge, cut) is showing.

**Flight:** the kite flies where its nose points and turns at a rate set by its agility, so it swoops in arcs like a real patang. The tail is a simulated rope, the sail flutters in gusts, and a let-out line sags and blows downwind.

**Battle physics (same laws as the simulator):** battle kites fly on the simulator's aerodynamics (`src/sim/aero.ts`), in metres and newtons, sub-stepped inside each 60 Hz frame.
- The sail's lift and drag come from its angle of attack to the apparent wind, with a gradual stall. Each kite's sail is the simulator's *Fighter* patang, scaled by its stats (lift → sail area and lift).
- **It handles like the simulator's Diamond Patang** (the kite the simulator starts you on), a little quicker on an agile kite and steadier on a stable one. The steering eases in, as in the simulator, so a tap is a nudge. The nose rights itself all the time: holding a side leans the kite over by about 40–60° and it drifts that way, instead of spinning round. Let the line out (RELEASE) and the nose spins freely, which is how a patang is turned. A sudden hard steer from level, or the other way, is a **quick turn** that slips out of a strike.
- **Launch, as in the simulator:** every battle starts with your helper holding the kite up downwind, low over the ground, on a short line. Tap **LAUNCH** (keyboard Enter or Space): they toss it up, and from then on only the wind, the line and gravity fly it, while the line runs out to the length on your reel. Pulling just after the launch helps it climb in light wind. After a crash the helper picks it up for the next launch; if you don't tap, they let go after 6 s. Rivals launch on their own.
- **Tilt the phone to steer:** with Settings → Controls → *Tilt the Phone to Steer* on, lean the phone like a steering wheel (right edge down turns right), as in the simulator. It adds to the on-screen steering.
- The kite flies on the surface of a sphere set by the line length, in a wind window: it pulls hardest low in the middle (the power zone) and eases off near the top, where it parks.
- The line only pulls. Its own weight and the wind's drag on it load the kite, as in the simulator. The tension meter shows the real line force.
- **Pull (khench)** draws line in hand over hand, in strokes: extra airflow, a tighter line and a faster kite. **Release (dheel)** lets the line run free, so the sail luffs, the kite drifts back downwind and its nose spins easily. That's how a patang is turned. Line you pull in stays in, and line you give stays out.
- **Kites fight 60 to 100 m up the line.** You start on 80 m and can let out up to 100 m. After LAUNCH the line pays out quickly while the kite rides high (more slowly when it is low), and strings can only fight once both kites are out 60 m or more. Until then a banner shows your line and says to let it climb. It takes about 6 s in a strong wind and 11 s in a light one.
- **The reel (charkhi)** sets the fighting line length, from 60 m to 100 m. Hold its **−** half to wind in or its **+** half to let out, or spin it (keyboard W / S). Letting out works like a real charkhi's brake: line runs out only while the kite pulls on it, so the line stays tight and the kite keeps flying as it goes back. It runs out faster in a stronger wind. RELEASE is the fast way to give line. The meter above the reel shows the line out, with ▲ / ▼ while it changes, and the phone ticks every 5 m.
- **The battle sky looks far away, like the simulator's:** kites are drawn about the size the simulator shows a kite on its line, with thin strings, and the rewards around them (coins, air-fuel orbs, stars, power-ups) are drawn to the same scale. Their pickup range follows what you see, a little generously.
- **The string behaves like the simulator's line:** it is a light rope pulled down by its weight and along by the wind, which only ever pulls. A tight line runs almost straight with a gentle bow, a slack one (RELEASE, or after a crash) hangs in a deep curve and blows downwind, and it swings when the kite moves fast.
- **A long line flies far away:** the kite is drawn smaller, its line sags more, and it reaches a little higher. It crosses the sky more slowly, while a short line is quick and agile. Kites are drawn at their usual size on the 80 m line. Rivals fly their style's line: aggressive 66 m, tactical 78 m, defensive 88 m. In a Friend Battle your line length is sent to your friend, so a far kite looks far there too.
- **Tug** snaps the line in for a burst of speed. **Dive** points the nose and pulls hard into a swoop.
- Running with the string moves your hand: running away loads the line and speeds the kite, running towards it slackens the line.
- An empty air-fuel tank weakens the sail, so the kite sinks low in the window.

### ⚔️ Skill-based kite fighting

Battles reward timing and string handling, not button mashing.

| Action | Reaction |
|---|---|
| **Aggressive attack:** hold Pull while the strings cross. A short wind-up, then a strike (your string glows orange; the rival's glows red when it strikes at you). | The opponent can **dodge** it. |
| **Release string (Dheel)** | The kite moves freely and takes little saw damage, but cannot saw. |
| **Pull string** | Tension rises and the kite swings round to change direction. |
| **Quick turn:** whip the nose round suddenly (hold the other side). Turning is fastest on a slack line. | Avoids a strike or cut. The attacker is left over-extended. |
| **Counterattack:** let go and PULL again (or snap a RELEASE) during the opening after a dodge. | A clean cut: big damage. A critical kite (75%+ damage) can be cut the same way. |

- **String tension meter** (🧵 in the HUD):
  - Slack (< 30%): poor control and a weak saw.
  - Optimal (green): full combat power.
  - Too tight (> 72%): stiff turns and a string that takes extra damage.
  - Pulling raises tension; Dheel and easing off lower it.
- **Wind strategy:**
  - Strong wind makes kites faster; side wind pushes them.
  - Sudden **gusts** are telegraphed about 1.3 s ahead by edge arrows and a HUD warning.
  - The air just above buildings and near the ground is **rough** and shakes the kite.
  - Being upwind of, or higher than, the rival gives a sawing edge.
  - Wind and gusts come from the shared match seed and clock, so both phones in a Friend Battle get exactly the same conditions.
- **Damage and durability:**
  - 0–25% Normal.
  - 25–50% Slight instability (wobble).
  - 50–75% Difficult to control (slower turns and steering).
  - 75–100% Critical (heavy wobble, sinks, and can be cut cleanly).
  - At 100% the string is cut.
  - **Battle rules** (Settings, Battle menu or the Friend Battle host): 🩹 *Durability* (above) or ✂️ *Elimination*, where one clean cut wins.
- **Fighting styles** (pick in the Battle menu, the kite screen or the Friend Battle lobby):

  | Style | Strengths | Weaknesses |
  |---|---|---|
  | ⚔️ Aggressive | High attack, fast strikes | 50% more fuel use; takes a little more damage |
  | 🛡️ Defensive | Takes 30% less damage; Dheel blocks more | Lower attack |
  | 🎯 Tactical | Balanced; counter-cuts hit 50% harder | Short openings, so it needs good timing |

  AI rivals each have their own style.

### 📱 Vertical or horizontal

Settings → **Screen** has three choices:
- 📱 **Vertical** (portrait, the default).
- 📲 **Horizontal** (landscape: a wider view of the sky).
- 🔄 **Auto-rotate**.

The pause menu also has a one-tap **Play vertically / horizontally** switch. On Android the choice locks the screen through `@capacitor/screen-orientation`. In a browser it locks where the browser allows it (installed or fullscreen); otherwise just turn the phone. The in-game layout adapts to both: in landscape the HUD runs along the top edge, PULL and RELEASE sit in the bottom corners with the reel between them, and the sky fills the middle.

### 🎨 Look

- **Kites:** paper patangs with sunlight shining through the sail, a billow that shifts as it flutters, bamboo spars (spine and curved bow) with highlights, a folded paper rim, the little *tukkal* tab, and a glint of sun as they turn.
- **Battle sky:**
  - layered sky gradient with horizon haze and a sun with bloom and slow rays;
  - lit cumulus clouds, pre-rendered once per size;
  - two ranges of hills;
  - a shaded skyline with rooftop tanks, antennas, temple flags and lit windows (more at dusk), mist at its base;
  - lit tree canopies, mown grass stripes and a soft vignette.
- **Sky Map:** a game palette over the OpenStreetMap tiles (greens, bright water, warm roads, pastel 3D buildings), a sky and haze at the horizon when tilted, and a sky-and-grass backdrop while tiles load.

### First run

New players get a short guided start (about 90 seconds, skippable):

1. Choose how to play: **Play anywhere** (2D, recommended) or **Sky camera** (AR). This can be changed later in the Menu.
2. **Fly your kite:** steer, pull and tug to grab 5 coins.
3. **Cut a kite:** a practice duel against an easy coach.
4. **Explore the Sky Map:** an easy kite waits right next to you, and a coach bubble says what to do next.

Every main screen has a **?** button with a short explanation, and the map has a **⚔️ Battle** button for Friend Battle, Quick Battle (vs the computer, matched to your Rank) and the nearest arena.

In battles, the **VS bar** at the top shows both HP numbers. Where the strings cross, a ring shows who is winning the saw: **green** = you, **red** = them, with a small balance meter underneath.

## Modes

- **📷 AR Camera:** the rear camera shows your real sky. An on-device scene analyser finds sky, clouds, trees, buildings and ground. Coins only spawn in open sky, and kites fly *behind* trees and buildings (occlusion). Turn your phone to look around (gyroscope "motion look"). If there isn't enough sky, the game asks you to point at the sky and pauses spawning, or you can switch to 2D.
- **🌤️ No Camera (2D):** a drawn sky with a city skyline, the same scoring and the same progression.
- **☝️ Fingertip tracking** (Settings): MediaPipe Hand Landmarker runs on-device. In AR mode it uses the rear camera, so you hold your hand in front of the phone. In 2D mode it uses the front camera.

## 🎮 On Gamoria

KiteVerse is also listed on the Gamoria game platform (repository `Dheeraj-Toolantu/gamoria`, at `public/games/kiteverse/`). To update it there, build and copy in one step:

```bash
npm run build:gamoria -- ../gamoria
```

`src/platform.ts` is the bridge. When the game is opened by Gamoria (`?embed=1` in a frame):
- it reports each finished battle, arena duel, Friend Battle, wild-kite catch and simulator flight as a Gamoria score (at most 20,000)
- it fills in the player's Gamoria name on first run
- it skips the offline service worker
- opened to fight one of Gamoria's AI rivals (`?rival=Name&rskill=0.6&rav=🧔&rstyle=aggressive`), it goes straight into a kite duel against that computer player, named "Name (AI)"

Opened any other way (the APK, a direct link), the bridge does nothing.

## ⚙️ Settings: one place for everything

Every setting in the app is on one **Settings** screen (Menu → Settings), in sections:

- **General:** screen orientation, sound, music, vibration, battery saver
- **Controls:** steering sensitivity, button size and opacity, simulator hand, tilt to steer, fingertip tracking
- **Battles:** 360° sky, battle rules
- **Kite Simulator:** flying assist, accessibility preset, low-distraction HUD
- **AR Camera:** occlusion
- **Map & Nearby Players:** real location (GPS) or Virtual Explore, and sharing with nearby players
- **Privacy:** what is stored and shared, and deleting local data

The pause menus in battles and the simulator have a **⚙️ Settings** button that opens the same screen on top of the paused game. Changes apply as soon as you close it.

## Sky Map: explore, catch, battle

The main screen is a live map of your real surroundings (MapLibre + OpenStreetMap). You are shown as your boy or girl flyer, drawn the same way as in battles, with a little kite on a string. The flyer walks, facing the way you move, whenever you move.

- **🪁 Wild kites** pop up around you one by one through each 10-minute window and fly off when it ends. Spawns are generated from your map cell and the current time, so two players standing in the same place see the same kites at the same moment. There are 11 original species, from common *Patang* to the legendary *Golden Makar*.
- **📳 Spawn alerts:** when a wild kite appears within ~300 m, the phone vibrates and plays a wind-chime jingle, and a banner shows what it is, how far and which way (rarer kites get a longer chime, more buzzes and a shinier banner). Every nearby player gets the same alert at the same moment. Alerts also come on the home screen and menus while the app is open, but never during a battle or a catch. Tap the banner to go after it.
- **Catching (AR only):** you can see every wild kite on the map and watch any of them in 2D, but to **catch** one you must be within range (~70 m, the circle around you) and in **AR** (camera on). You fly *your own* kite (drag on the sky, or use your fingertip with tracking on) with a 🪝 hook swinging under it on a short line. Steer the hook into the wild kite's trailing string to snag it; agile kites dodge. Each snag uses one hook. Then hold **PULL** to reel it in while it fights back: when it flashes **!** it is about to yank, so ease off until the yank passes. Pulling through yanks builds strain and snaps your line, and the kite may then escape. Rare and high-level kites reel in slower and yank more often; Silver and Golden hooks reach further, reel faster and hold harder. You have 90 seconds to hook it before it drifts away. The first-time tutorial kite can also be caught in 2D.
- **🧭 Travel to a kite:** tap a kite that's too far away and a travel card shows how far it is, which way, about how long it takes on foot, and how long before it flies off. Tap **Travel there** and an orange dotted path joins you to the kite. A guide banner at the top counts the metres left, with a progress bar and an arrow that points the way (✕ stops the trip).
  - In **Virtual Explore** your flyer jogs there by themselves. Press an arrow to take over.
  - With **GPS** you walk there yourself, following the path.
  - When you arrive the phone buzzes and the catch card opens. If someone else catches the kite first, or it flies away, the trip ends and tells you why.
- **Caught kites vanish for everyone:** the first player to land a kite claims it, and it disappears from every nearby player's map and AR view, with a short "caught by another player" notice. If two players land it at the same moment, only the first claim counts. Catches made in virtual explore stay on that phone.
- **🎐 Kite Stops** are real public landmarks (artworks, monuments, fountains, viewpoints) from OpenStreetMap. Spin one for hooks, coins and XP; it refills after 5 minutes.
- **🏟️ Sky Arenas** are real named parks. Challenge the champion in a string duel with your battle kite. A win gives coins, Golden Hooks and XP, and the arena then rests for an hour.
- **Kites / Kite Dex:** see your collection with Sky Power (SP), power kites up with coins, choose your battle kite, release extras, and fill the 11-entry Dex.
- **Bag:** hook inventory and a coin shop. Every 1 km walked with GPS gives +10 hooks and +100 coins.
- **Safety:** above ~30 km/h the game assumes you're in a vehicle and hides kites and stops. Speed and walking distance ignore normal GPS jitter. Places are only public parks and landmarks, and private-access places are skipped. Where OpenStreetMap has no data, virtual stops and arenas fill in.
- **🕹️ Virtual Explore:** no GPS, or you'd rather not walk? Turn off **Use My Real Location** in Settings and move around the map with the on-screen D-pad (or arrow keys).

## 🤝 Friend Battle (real-time multiplayer)

Battle a friend live, phone to phone: **⚔️ Battle → Friend Battle** on the map (also in the Menu).

1. One player taps **Create Room** and gets a 5-letter code. **Invite Friend** shares it (with a join link on the web version).
2. The other player taps **Join** and types the code. You can be in the same park or in different cities; both phones just need internet.
3. The guest taps **I'm Ready** and the host taps **Start Battle**. Each player sees their own kite on the left and their friend's on the right, with the same wind.
4. Cross strings, strike, dodge and counter-cut. The first string to snap loses; after 90 seconds the less damaged kite wins. **Battle Again** keeps the room and the score.

How it works: the phones talk directly over WebRTC (via [PeerJS](https://peerjs.com/)). PeerJS's free public server only introduces the two phones; if a network blocks direct links, PeerJS's free TURN relay passes the data through. Each phone simulates its own kite and sends its position 20 times a second. The **host's phone is the referee**: it runs the duel rules (`game/duel.ts`) and sends both HP bars to the guest, so the two screens always agree on who won. If a friend closes the app or loses connection, the other player wins by forfeit.

To use your own signalling server instead of the public one, run `npm run peer-server` (port 9000) somewhere reachable, and build with `VITE_PEER_HOST`, `VITE_PEER_PORT`, `VITE_PEER_PATH` and `VITE_PEER_SECURE`.

## 👥 Nearby players (opt-in)

Tap **👥 Nearby** on the map to see other kite fliers within about 2 km, on the map and in a list, and **⚔️ Challenge** them. They get a pop-up with **Accept / Decline / Ignore player**; accepting drops you both into a Friend Battle, with no code to type.

Privacy and safety rules (enforced in `src/net/nearby.ts`, not just the UI):

- **Off by default.** Turning it on shows what will be shared first. It can be turned off from the same sheet or in Settings.
- **Rough area only:** positions are snapped to a ~220 m grid on the phone before they are sent, and snapped again on receipt.
- **Only name, avatar, Rank and battle-kite name** are shared. There is no chat. The phone signs in to Firebase anonymously (no email, no Google account); that anonymous id stays the same on one install.
- **Two-way:** you only see others while you are sharing a real GPS location yourself. Nothing is shared or shown in Virtual Explore (so nobody can teleport around to look for people), at vehicle speed, or while the app is in the background.
- **Short-lived:** a player's entry is deleted when they turn the feature off or leave GPS mode, and is ignored by everyone else 3 minutes after its last refresh (each phone refreshes every 30 s). Challenge messages are deleted as soon as they are read.
- Challenges are limited to one every 20 seconds, unanswered ones expire after 45 s, and **Ignore player** hides someone's challenges for the session.

### Backend: Firebase (project `gamoria-in`)

Nearby Players uses Firebase **Anonymous Auth** and two Firestore collections, `kiteNearby/{uid}` (one entry per player who is sharing) and `kiteInbox/{id}` (challenge and decline messages). Shared catches use a third, `kiteCatches/{id}`: one tiny document per caught wild kite (`cell`, `win`, `at`, `expireAt`), with no player id or position beyond the ~2 km cell. The rules let the first catcher create it and nobody change or delete it. The web config in `src/net/firebase-config.ts` is a public client value, as Firebase intends; access is controlled by the security rules.

1. **Authentication → Sign-in method:** Anonymous must be enabled (it already is in `gamoria-in`).
2. **Firestore rules:** paste `firebase/kite-nearby.rules` inside the existing `match /databases/{database}/documents { ... }` block and publish. The snippet only adds the three kite collections; it does not change any other rule. It checks that a player can only write their own entry, that positions are snapped to the ~220 m grid, that field sizes are limited, and that challenges only go between two players who are both sharing.
3. **Recommended:** in **Firestore → TTL policies**, add a TTL policy on the field `expireAt` for the collection groups `kiteNearby`, `kiteInbox` and `kiteCatches`, so entries from phones that died without cleaning up are removed automatically.

**Testing the rules:** `npm run test:rules` starts the Firestore emulator (via `npx firebase-tools`, Java required) and runs `tests-emulator/`. Set `RULES_FILE=/path/to/full.rules` to test the snippet merged into your full production rules.

**Testing offline:** in a dev build, set `localStorage['gy.nearbyEmulator'] = '{"firestore":{"host":"127.0.0.1","port":8080},"auth":"http://127.0.0.1:9099"}'` to use the Firebase emulators, or run `npm run nearby-relay` and set `localStorage['gy.nearbyRelay'] = 'ws://127.0.0.1:9100'` for a tiny WebSocket stand-in.

The Firebase free (Spark) plan allows 50,000 reads and 20,000 writes a day. Each sharing player writes about 120 times an hour, so this covers a small test group; a larger launch needs the Blaze (pay-as-you-go) plan.

## 🌬️ Realistic Kite Simulator

Menu → **Realistic Kite Simulator**. This is a separate mode from the battles. The battles now use its aerodynamics too (see Battle physics above). It follows the *Realistic AR Kite Flying Simulator* BRD/FRS, built in this app's TypeScript stack instead of Unity.

- **Physics (`src/sim/`).** SI units at a fixed 120 Hz step. Lift and drag come from the angle of attack, with a gradual stall. The line stretches, sags, only pulls and can snap. There is gravity and a tail. The wind field has gusts, turbulence, veer, height shear, wind shadow behind obstacles and scripted lulls or gusts. Every number on screen is labelled **simulated**.
- **Seven kites:** Diamond Patang, Fighter, Rokkaku, Delta, Box, Parafoil and Stunt. Each has its own mass, area, lift, drag, stall angle, bridle, stability, turn rate and line load.
- **Controls.** Steer by touching the left or right side, or by tilting the phone. Use Pull, Release, the virtual reel or the keyboard. Beginner assist adds a slip clutch that pays out line before it can snap.
- **Modes:**
  - Free Flight in 3D or AR
  - Training Academy: 8 lessons, from basics to landing
  - Precision Challenges: ring courses against the clock
  - Kite Festival, with AI kites
- **Look.** The same jointed boy or girl as in battles, who reaches up, pulls back, gives line and braces while tangled, in front of the battle-style panorama (hills, city skyline, trees and clouds). The camera stands behind the flyer and keeps both the flyer and the kite in view.
- **Obstacles.** Trees and buildings. A kite can brush a tree, get tangled and be tugged free by pulling and releasing.
- **Scoring.** Weighted skill score: stability 25, altitude 15, string 20, wind 20, manoeuvres 10, safety 10. The summary explains each part, and parts that weren't tested are left out and the rest re-weighted.
- **Progression.** Ranks from Beginner to World Champion, cosmetic-only unlocks, and daily and weekly missions. Saved on the device.
- **AR flow:**
  1. Safety screen
  2. Sky scan with camera, motion, light and steadiness checks
  3. Set the launch direction
  4. Flight

  Losing tracking (sensors stop, a dark camera, walking, or the app hidden) freezes the flight and points the player back. AR always has a "Play in 3D" fallback.

**Honest limits.**
- The WebView has no ARCore depth or plane anchors. Trees and buildings in AR are *estimated* from the camera's sky detection at a distance the player picks, and occlusion is only shown where that estimate is confident.
- The wind is simulated, not measured.
- Analytics (FR-029) and multiplayer flying (FR-030) are not built yet.

Tests: `tests/sim.test.ts` covers the physics acceptance criteria and `tests/sim-game.test.ts` covers lessons, scoring, tracking, occlusion and progression.

## Training stages

These are under **Menu → Training**:

1. **Sky Training:** learn to steer, pull and tug; collect 10 coins.
2. **Wind Challenge:** gusty, simulated wind; collect 20 coins in 90 s. Power-ups appear.
3. **Kite Battle:** a 75-second string duel against an AI rival. When the strings cross, the faster, well-tensioned string saws the other. Pull to strike, quick-turn to dodge, and pull again in the opening for a clean cut. Shield blocks it.
4. **GPS City Challenge:** fly at 3 parks near you or in a chosen city.
5. **Champion Cup:** 3 duels in a row against stronger AI rivals.

## Free / open tech used

| Need | Used | Cost |
|---|---|---|
| Map rendering | [MapLibre GL JS](https://maplibre.org/) | Free, open source |
| Map tiles | [OpenFreeMap](https://openfreemap.org/) vector tiles, falling back to OSM raster tiles | Free, no API key |
| Parks / play zones | [OpenStreetMap](https://www.openstreetmap.org/copyright) via the Overpass API | Free |
| Hand / fingertip tracking | [MediaPipe Tasks Vision](https://developers.google.com/edge/mediapipe) (on-device) | Free |
| Camera | `getUserMedia` | Built into the browser |
| Friend Battle networking | WebRTC via [PeerJS](https://peerjs.com/) (free public signalling + TURN) | Free |
| Nearby players | [Firebase](https://firebase.google.com) Anonymous Auth + Firestore | Free tier (Spark) |
| Rendering, physics, AI | Custom Canvas 2D engine (this repo) | n/a |

OpenStreetMap attribution is shown on the map, as its licence requires. For heavy production traffic, host your own tiles or use a paid OSM tile provider. The public OSM tile server has a fair-use policy.

## Privacy and safety (BRD §14)

- Camera frames are analysed on the device and are never uploaded or stored.
- Location is used only when you tap **Use My Location**. It is never shown to other players. Friend Battle sends only your player name, avatar, kite and in-game kite position, never your location. Nearby Players is opt-in and shares only a rough area (~220 m grid); see [Nearby players](#-nearby-players-opt-in). To hide kites that others caught, the Sky Map asks the server for catches in the ~2 km areas around you; when you catch a kite it records only that this kite is gone, not who caught it.
- Rewards are only placed in OSM parks. The game never asks you to visit roads, rooftops or private property, and never asks you to chase birds. The kite fight is entirely virtual.
- Pause is always available, and the game pauses automatically when the app goes to the background.

## Project layout

```
src/
  main.ts            screens & flow (Sky Map, catch, stops, arenas, dex, bag, training levels, results)
  world/species.ts   wild kite species, stats, Sky Power
  world/spawns.ts    deterministic spawns, stops/arenas (OSM + virtual), catch maths
  world/skymapview.ts  player-following MapLibre map with markers
  game/encounter.ts  catch mini-game (fingertip flick, ring, curve, wobble)
  data.ts            kites, bots, level definitions
  storage.ts         local save data, stars, unlocks
  audio.ts           synthesised sound effects and music
  game/engine.ts     game loop, input, spawning, duels, AR compositing, HUD feed
  game/physics.ts    deterministic battle kite physics on the simulator's aerodynamics (sail lift/drag, line on a sphere, air fuel, tug, dive, dheel)
  game/tail.ts       rope-simulated kite tail
  game/duel.ts       string-crossing and cut rules (pure functions)
  game/wind.ts       seeded wind field
  game/render.ts     kite, coin, sky and skyline drawing
  ar/camera.ts       camera helpers
  ar/scene.ts        sky / cloud / tree / building / ground segmentation heuristic
  input/hand.ts      MediaPipe fingertip tracking (point, flick, pinch)
  map/zones.ts       cities, parks, distance, GPS check-in rules, Overpass parsing
  map/mapview.ts     MapLibre map with zones and the player marker
  net/room.ts        Friend Battle rooms (PeerJS WebRTC, codes, heartbeat)
  net/protocol.ts    messages exchanged between the two phones
  net/nearby.ts      nearby players: cells, fuzzing, presence merge, dev relay transport
  net/nearby-firebase.ts  Firestore transport for nearby players
tests/               unit tests (physics, duel, scene, zones, saves, spawns, catching, rooms, nearby players)
```

```bash
npm test           # unit tests
npm run build      # type-check + production build into dist/
```

## Deploy

`.github/workflows/pages.yml` tests, builds and publishes to GitHub Pages on every push to `main` (and to the current development branch). In the repo, go to **Settings → Pages → Source: GitHub Actions**, then open the Pages URL on your phone.

## Not in this MVP yet (needs a backend or native app)

- **Random matchmaking and battles with more than 2 players.** Battles are 1 vs 1, with a friend (room code) or a nearby player (challenge); arena and Champion Cup opponents are computer-controlled. Because the host's phone is the referee, a modified app could cheat; a server-side referee would be needed for ranked play. Nearby Players has no reporting or blocking beyond "Ignore player" for the session.
- **Spawn alerts while the app is closed or in the background.** Alerts work while the app is open. Push notifications to a closed app would need a server sending Firebase Cloud Messaging and a native notification plugin. Catches are checked only by the rules (first claim wins); a modified app could claim kites it never caught, and a server-side check would be needed to stop that.
- **Google / Apple / phone sign-in, online leaderboards, server-side reward validation** (BRD FR-001, AC-07). Progress is currently saved in the browser.
- **World-tracked AR with depth (ARCore / ARKit) and geospatial anchors.** The browser version uses camera overlay, gyroscope look and colour-based sky segmentation. The BRD recommends Unity AR Foundation for full native AR.
- **Bird detection and ML segmentation models.** The current sky detector is a fast heuristic.
