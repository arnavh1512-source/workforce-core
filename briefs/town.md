# Agent Town: shared design (read all of it)

The owner's words, condensed: "My dashboard is a town. Many agents run as small, cute characters. A boss in a suit and tie calls the workers, who wear simple ties in different colours. Each domain has its own building (finance, invoice, HR, sales, marketing...). Agents run around, in cars, flying, with jetpacks or gliders. While playing they carry NO files. The moment the boss or manager calls, the one called knows, stops playing, answers, and goes to a building with a file in hand, sits at a desk and works. Characters are seen calling each other all the time: phones in hand, a visible connection between the two, talking about what to do. Click an agent: a brief of what it is doing right now, what it will do next, how it is connected to the work. A chatbot for all agents. A park, fountain, slides, seesaw, playground, roads, lights, sky, sun, day and night, everything. More action, more motion, flawless, engaging, reactive."
Out of scope for now: a character roaming on the PC desktop or phone home screen.

## Tech
- Plain ES modules, no build step, no minifying, no framework. Files in apps/town/: index.html, town.css, js/*.js. Three.js 0.185.0 through an importmap: "three" -> https://cdn.jsdelivr.net/npm/three@0.185.0/build/three.module.min.js. No addons, no external models, textures or images: everything is drawn in code (canvas textures for signs are fine).
- It will be published as a claude.ai artifact: only relative files, that CDN and Google Fonts load; no alert/confirm/prompt; storage only in try/catch.
- Must run at 60 fps on a normal laptop and stay smooth on a phone (400px wide portrait too). Merge static geometry into a few meshes with vertex colours; reuse geometries and materials; pool everything; allocate nothing per frame in hot paths. pixelRatio at most 2 (1.5 on phones), shadow map 2048 (1024 on phones).
- Honest: all activity is made up. One small line says so: "Demo town: activity is made up until it is connected to your workforce". HR, Marketing and Invoices are marked "planned".

## Look
Soft, toy-like, rounded low-poly diorama on an island, sunny and saturated, cute big-headed characters. Looks like a shipped indie game, not a tech demo. Fonts: Fredoka (headings) and Nunito (body). UI cards: solid, warm white, dark ink text, big radius, one coral accent; no emoji icons, no purple gradients, no tracked capitals. Text at least 13px, targets 44px.

## Coordinates (1 unit is about 0.6 m; character about 2.7 tall; y up; +z towards the default camera)
- Ring road: rounded rectangle, centreline x = +-32, z from -26 to 46, corner radius 9, width 7; drive on the left; pavement 2.5 wide on both sides.
- Buildings face the ring; body about 18 wide x 9 deep; in front an open TERRACE with 4 desks facing outward so people at work are always seen. North row, front +z, centres z=-41: finance x=-29, townhall x=0 (biggest, clock tower), sales x=29. West column, front +x, centres x=-47: invoice z=-12, hr z=12, frontdesk z=36. East column, front -x, centres x=47: marketing z=-12, reports z=12, skyport z=36 (jetpacks, gliders, hangar, garage).
- Each building is recognisable without its sign: finance = columns, pediment and a big coin; invoice = giant paper invoice on the roof; hr = house with a big heart; sales = striped awning and a big target or rising arrow; marketing = giant megaphone; reports = bar chart on the roof; frontdesk = big service bell; skyport = windsock and landing pad. Sign with its name on each.
- Park inside the ring (x -25..25, z -19..39): fountain plaza (0,0) r 5; slide about (-16,10); seesaw (-8,18); swings (-18,24); merry-go-round (-6,8); trampoline (-14,33); pond with ducks and a small bridge (16,12) r 6; football pitch with goals (13,29) 18x11; dance stage (0,34); 4+ benches round the plaza; ice-cream cart (11,-9). Trees, flowers, lamps, bins, hedges, picnic rugs around, never on activity spots or paths.
- Sky: gradient dome, sun, moon, stars, drifting clouds, birds, a hot-air balloon, sea around the island with a boat; fireflies at night; lamps and windows light up at dusk.

## Module contract (exact names; do not change without need, and write any change at the end of this file under "Changes")
js/data.js (Life): AGENTS, DOMAINS, job templates.
js/build.js (World): Kit helper that merges coloured shapes.
js/people.js (World):
  createPerson({role:'boss'|'manager'|'worker', skin, hair, hairColor, shirt, tie, extra, scale}) -> person
  person.root (THREE.Group; root.position is the feet; root.rotation.y=0 faces +z)
  person.pose: one of idle, walk, run, sit, type, phone, talk, wave, cheer, dance, jump, climb, slide, swing, seesaw, spin, kick, eat, fly, glide, drive, startled, think, sleep. Setting it blends smoothly (damped, never snaps).
  person.speed (for walk and run cycles), person.talking (bool: mouth and gestures), person.look (Vector3 or null: head turns to it)
  person.set({file, phone, jetpack, glider, icecream}) shows or hides props with a little pop; the file is in the right hand, the phone in the left at the ear in pose 'phone'.
  person.update(dt, time); person.headWorld(outVec3). Blinks by itself. Boss: dark suit, white shirt, red tie, glasses, moustache or grey hair, a bit bigger. Manager: waistcoat, tie, headset. Workers: coloured shirts and simple ties, varied hair, skin, extras (glasses, cap, bun, beard, bow).
js/world.js (World): createWorld(renderer, {mobile}) -> world
  world.scene, world.camera; world.update(dt, time)
  world.setHour(h 0..24), world.hour; the caller moves time. world.night (0..1)
  world.buildings[id] = {id, x, z, ry, curb:s, door:Vector3, seats:[{pos:Vector3, ry, desk}] (4 each; boss and manager have their own spots at townhall: world.bossSpot, world.managerSpot), roof:Vector3, labelPos:Vector3, setBusy(n)}
  world.loop(s, lane:+1|-1, out) -> {x, z, ry}; world.loopLength; world.curbOf(x,z) -> s and a pavement point
  world.obstacles = [{x,z,r}]
  world.play = { slide:{ladder,top,bottom,...}, seesaw:{seats:[2 Object3D to follow], set(angle)}, swings:[{seat:Object3D, set(angle)}...2], carousel:{spots:[4 Object3D], set(angle)}, trampoline:{pos, set(squash)}, pitch:{x,z,w,d, goals, ball}, stage:{spots:[4]}, benches:[{pos,ry,seats:[..]}], cart:{queue:Vector3}, pond:{edge:[..]}, picnic:[..] }
  world.cars: pool; world.takeCar(color) -> car {root, seat:Object3D, wheels turn by set speed, horn()} ; world.freeCar(car)
  world.links: pool of call lines; world.link(getA, getB, color) -> {end()}: a lively arc of dots flowing between two heads
  world.fx.burst(pos, kind) kinds: confetti, dust, sparkle, splash, hearts, notes; world.fx.jet(pos)
  world.pick(ndcX, ndcY, people) -> index or -1 (forgiving: nearest within about 34 px on touch), world.pickBuilding(ndcX, ndcY) -> id or null
js/sim.js (Life): createSim(world, {onEvent}) -> sim: agents, behaviours, calls, jobs, travel. sim.update(dt,time); sim.agents; sim.jobs; sim.assign(agentId|domainId, text) ; sim.brief(agentId); sim.approve(jobId); sim.stats()
js/ui.js (Life): DOM: header, bubbles, panel, building chips, approvals, chat. js/main.js (Life): boot, loop, camera controls, picking.

## Worktree and rules
Worktree: /tmp/claude-0/s/827574268745/scratchpad/w-town (branch work/town). Touch ONLY apps/town/. No npm install, no changes elsewhere, NO push, no further agents, no `git merge` or `reset --hard`. Each worker commits only its own files, messages ending with:
Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01SrnwmNVCVK9bvRGGCwcT7W
Looking at it: Playwright and Chromium are pre-installed (require('playwright') works; launch with args ['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']). Serve apps/town with a tiny static server on your own free port, and route the jsdelivr three URL to the local copy in /tmp/claude-0/s/827574268745/scratchpad/three/package/build/ (three.module.min.js imports ./three.core.min.js). Software rendering is slow, so judge frame cost by renderer.info (aim under 350 draw calls and 400k triangles) and CPU time per update, not fps. Put screenshots and test scripts in /tmp/claude-0/s/827574268745/scratchpad/town-look/, not in the repo. LOOK at your screenshots critically and fix what is ugly: floating, clipping, crowded, wrong scale, muddy colours. The machine is shared: one browser at a time, close it. Commit often: a usage limit may cut you off.

## Changes

World -> Life (additions; the contract names are unchanged):
- Extra modules: js/layout.js (all coordinates, PLACES, PATHS, no meshes), sky.js, buildings.js, park.js, effects.js, cars.js. world.js glues them.
- All seated poses put the seat 0.55 above person.root (SEAT_HEIGHT). Every seat Object3D/pos I give (car, seesaw, swings, benches, desks) is already the ROOT position: just copy it. Moving seats are also turned (swings, seesaw, carousel, car): copy their world quaternion too if you can; rotation.y alone also works.
- poses `jump`, `swing`, `seesaw`, `fly` read how you move root (vertical and forward speed), so they stay in step by themselves. `jump` hops on the spot when root is still. Set pose 'phone' shows the phone, 'fly' the jetpack, 'glide' the glider even without set().
- person.look may be a Vector3. person.dispose(). car.speed (m/s) or car.setSpeed(v); car.root goes at y 0; seat pose in cars: 'drive'.
- world.ground(ndcX, ndcY, out) = where a screen point meets the ground. buildings[id] also has name, color, w, h, gate (Vector3 between terrace and pavement). play.slide.at(t 0..1, out) = root position along the slide, play.slide.ladderTop.
- seats[i].desk is the desk top (Vector3). world.play arrives with the next commit of park.js (very soon).
- world.play is live now (park.js committed). play.pond also has x, z, bridge; play.picnic[i].seats; play.stage.spots[i] = {pos, ry}.
- Life: extra modules js/nav.js (paths), js/traffic.js (cars), js/play.js (games), js/chat.js (answers). main.js calls world.update(dt, time) first, then sim.update(dt, time), then renders, so sim has the last word on car scale and positions.
- Life: createSim(world, {onEvent, random}); extra methods warm(secs), brief, decline, waiting(), gather(), applyEvent(), findAgent(), people (array for world.pick), byId, health, live. sim creates the people itself and adds person.root to world.scene (rotation order YXZ; rotation.x flips, rotation.z banks).
- Life reads from world, beyond the contract: play.stage.spots, play.benches[].seats, buildings[id].roof.y (flight height), world.ground(ndcX, ndcY) if present.
- persons far from the camera switch to a simpler body by themselves (peopleDetail in world.update); in wide views renderer.shadowMap.autoUpdate is off and shadows refresh every second frame. createWorld sets tone mapping, shadow map and colour space on the renderer; set size and pixelRatio yourself.
