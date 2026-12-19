# Tarnwald: the wild version (design vision, draft for the owner)

Written 19 Dec 2026 at the owner's request: "act as a designer, no limits on imagination". Nothing here is
approved yet. Every idea is original to Tarnwald and grounded in real alpine places, not in any other game.
Each idea carries a size: **S** (a day or less), **M** (a few days), **L** (a week or more).

## The one-line pitch

A valley that changes its mood every time you open it: fog lakes at dawn, golden larches in autumn, storm
fronts spilling over the pass, and roads that feel hand-carved into the mountain.

## 1. Signature moments (what people screenshot)

1. **The fog sea (S–M).** Some mornings, cold air fills the valley with a flat white fog. You start in grey
   murk at the lake and climb the Kaltenjoch hairpins until you burst out above it into sunshine, with the
   peaks floating on a white sea. The timed route "Durch den Nebel" starts at the harbour and ends above the
   fog. The tech is already half there: the atmosphere code has a low valley haze layer; this makes it dense,
   flat-topped and seeded per day.
2. **Golden larches (M).** In autumn the larch forests on the north slopes turn gold and drop needles on
   the road. Larch is already a planned Blender tree (Task 4b).
3. **Alpenglow (S).** For five minutes after sunset, the snow peaks glow pink while the valley is already in
   blue shadow. That's a sky and grade preset at the very end of the golden hour.
4. **Avalanche galleries (M).** On the upper pass, the road runs through concrete galleries open on the
   valley side. Light strobes through the pillars, the engine echoes, and you see the valley in flashes.
   They're modelled in Blender from the road kit's concrete set.
5. **The Vellen dam (L).** A curved concrete dam closes the Ilsbach gorge. A road runs along its crest,
   80 m above the river, with a speed trap in the middle. The reservoir behind it is a second, wilder lake.
6. **Waterfall tunnel (M).** A short rock tunnel where the Ilsbach falls over the portal. You drive through
   a curtain of spray, and the wipers come on in the cockpit view.

## 2. A living valley (cheap, but it's what makes a world feel real)

- **Cow crossings (M):** cows with bells stand on the Hofstetten farm tracks. Slow down or they block the road.
- **Lake ferry and steam train (L):** a paddle steamer crosses Lake Vellen. A short narrow-gauge line runs
  along the lakeshore, with level crossings whose gates come down; beat the train to the crossing.
- **Church bells (S):** Vellhaven's bell rings the hour, and the sound echoes off the valley walls.
- **Cyclists on the pass (M):** a few riders on the climb, so overtakes are part of the drive.
- **Hay, wood piles and washing lines (S, once Task 6b's props exist):** what makes farms look lived-in.

## 3. Weather and seasons, seeded (the "random every time" the owner asked about)

Roads stay hand-designed: computer-made roads drive worse. What's random is everything on top of them:

| Seeded per session | Effect |
|---|---|
| Season (spring, summer, autumn, first snow) | Tree colours, snow line height, ground colours |
| Weather front | Clear, high cloud, storm over the pass, rain, fog sea |
| Time of day at start | Dawn, golden hour, noon, night |
| Event placement | Which speed traps and viewpoints are lit up as today's "daily three" |

Rain makes the roads wet. Water pools in dips (the build already computes water flow along the terrain),
the asphalt turns dark and mirror-like, and spray kicks up behind the car.

## 4. The festival hub, Tarnwald style

Forget a stadium stage. The hub is **the old ferry pier at Vellhaven**: string lights, food stalls, a
wooden stage over the water, and the garage in a converted boathouse. At night the pier lights reflect in
the lake. From there, five event families:

1. **Pass runs:** timed climbs and descents (already planned as timed routes).
2. **Speed traps:** dam crest, lakeshore straight, airfield (below).
3. **Viewpoints:** drive to them, and the camera swings into a photo moment.
4. **Gravel runs:** forest and farm tracks, loose surface, dust plumes.
5. **Night lantern run:** a route through Vellhaven's lanes at night, lit by lanterns and windows.

**New place: the Mirrenwald airfield (M).** A disused grass and concrete strip on the valley floor: top
speed runs, wide drifts, and a hangar for photo shoots.

## 5. The look: rules for photo-real

1. **Light does most of the work:** low sun, soft long shadows, haze that fades distant ridges, alpenglow.
2. **Nothing is clean:** dirt at the road edges, leaves, tyre polish, patched asphalt, moss on walls.
3. **Density at the road edge:** trees, shrubs, posts and walls within 5–20 m of the road, where the eye is.
4. **Motion:** motion blur at speed, camera shake on gravel, spray and dust.
5. **Cut slopes look built:** road cuttings get stone walls, nets, grass and shrubs. Today they show as bare
   grey rock wedges, which is the biggest eyesore in the current world (see view_aerial_sw.png).

## 6. Ray tracing, done the browser way

- **Baked (M):** Blender's Cycles ray tracer bakes sky light and bounce light into the world and the
  buildings. Free at runtime.
- **Screen-space reflections (M):** wet roads, car paint, the lake.
- **Later, on WebGPU (L):** real ray-traced reflections for the car only, where it matters most.

## Suggested order

1. Fix the road cut slopes (walls, grass and shrubs instead of grey wedges) and place the Blender trees along
   the roads: the biggest visible jump.
2. Motion blur, alpenglow, and the fog sea: cheap and spectacular.
3. Wet roads and seeded weather.
4. The pier hub, the airfield, the dam.
5. Living valley details.
