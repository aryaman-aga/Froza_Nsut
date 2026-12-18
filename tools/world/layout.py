"""Every hand-placed coordinate of the Tarnwald valley (design 6.2).

Axes: +X east, +Z south (north = -Z), metres. Lake Vellen surface at y = 0.

Topography in one paragraph: Lake Vellen lies E-W in the south-centre. Vellhaven sits on its
gentle north shore. North of the village the Kaltenjoch valley climbs to the saddle (+820 m)
between the Grauspitz massif (NW) and the Sonnkopf ridge (SE). From the saddle a high valley
descends east into the Hofstetten basin (farmland, +150..+260 m), which drains south through the
Ilsbach gorge into the lake's east end. Sonnhang is the sunny SW flank of the Sonnkopf ridge above
the village. Mirrenwald is the forested hill country west of the Kaltenjoch valley. The south
shore is a steep mountain wall straight out of the water. Peaks around the edges reach ~2000 m.
"""
from __future__ import annotations

# ----------------------------------------------------------------------------- grid / file constants

CORE = dict(min=-4096, size=8192, res=4096, hMin=-100, hMax=2400, file="height.png")
FAR = dict(min=-16384, size=32768, res=1024, hMin=-100, hMax=2400, file="height_far.png")
MAP_RES = 2048
BOUNDARY = 3950
WATER_LEVEL = 0.0
SEED = 20261218

# ----------------------------------------------------------------------------- lake

LAKE_NAME = "Lake Vellen"
# shoreline polygon (clockwise seen from above with z south: W tip -> north shore -> E tip -> south shore)
LAKE = [
    (-2420, 1480), (-2330, 1270), (-2150, 1100), (-1900, 980), (-1600, 905), (-1300, 860), (-1050, 835),
    (-860, 818), (-700, 806), (-560, 800), (-420, 800), (-280, 806), (-120, 822), (60, 842), (300, 862),
    (650, 880), (1000, 896), (1350, 912), (1640, 930), (1800, 950), (1930, 1000), (2050, 1100), (2110, 1250),
    (2080, 1420), (1950, 1580), (1750, 1730), (1450, 1870), (1100, 1985), (700, 2060), (300, 2100),
    (-100, 2120), (-500, 2120), (-900, 2100), (-1300, 2050), (-1650, 1960), (-1950, 1830), (-2200, 1690),
    (-2360, 1590),
]
LAKE_MAX_DEPTH = 78.0
# harbour basin: quay edge (deep water right at the shore) between these x on the north shore
HARBOUR = dict(x0=-640, x1=-380, quay_z=800, depth=3.5)

ISLAND = dict(x=470, z=1560, rx=175, rz=105, rot=0.35, height=24.0, name="Vellen island")

# ----------------------------------------------------------------------------- terrain design

# Mountain block: smooth base heights (x, z, height, radius) blended with Gaussian weights.
BLOCK_POINTS = [
    # north edge and the Grauspitz massif
    (-1500, -3150, 1900, 900), (-2700, -3300, 1750, 1100), (-500, -3600, 1650, 800),
    (700, -3500, 1750, 900), (1700, -3500, 1850, 900), (3000, -3300, 1950, 1000),
    # east edge
    (3600, -1800, 1700, 900), (3700, -400, 1550, 900), (3600, 1200, 1500, 900), (3300, 2800, 1600, 1000),
    # south wall
    (2000, 3300, 1700, 1000), (600, 3500, 1800, 1000), (-900, 3450, 1750, 1000), (-2400, 3200, 1650, 1000),
    # west edge
    (-3700, 2100, 1450, 900), (-3800, 600, 1300, 900), (-3800, -1000, 1350, 900), (-3700, -2400, 1600, 900),
    # Sonnkopf ridge between the Kaltenjoch valley and the Hofstetten basin
    (550, -2000, 1300, 650), (900, -1100, 950, 600), (1300, -450, 560, 500),
    # Mirrenwald hills (low)
    (-2300, -500, 620, 900), (-1600, 200, 380, 700), (-2900, -1500, 900, 800), (-1500, -1500, 700, 700),
]
BLOCK_DEFAULT = (1700.0, 2600.0)  # (height, weight radius) far from every point

# Peaks (x, z, height, radius): sharp summits added on top of the block
PEAKS = [
    (-1480, -3120, 2210, 1150),   # Grauspitz
    (650, -2050, 1560, 800),      # Sonnkopf
    (1650, -3650, 2080, 1100),
    (3150, -3150, 2150, 1100),
    (3700, -1500, 1950, 1000),
    (-3500, -2900, 2000, 1100),
    (-600, 3550, 2050, 1100),
    (1500, 3450, 1950, 1000),
    (-2600, 3300, 1900, 1100),
    (3500, 2300, 1850, 1000),
    (-3850, 1000, 1650, 900),
]

# Valleys: axis polyline with per-vertex (x, z, floor, half_width, wall_a, wall_b). wall height at
# lateral distance t beyond the floor = a*t + b*t^2. They carve the block by smooth-min.
VALLEYS = {
    # Kaltenjoch valley: from the village north to the saddle (+820) and beyond to the north
    "kaltenjoch": [
        (-420, 560, 8, 140, 0.10, 0.00045),
        (-380, 100, 70, 180, 0.16, 0.00050),
        (-330, -500, 150, 220, 0.22, 0.00055),
        (-300, -1100, 260, 230, 0.26, 0.00060),
        (-290, -1700, 470, 260, 0.28, 0.00060),
        (-260, -2250, 700, 260, 0.26, 0.00060),
        (-240, -2650, 820, 220, 0.24, 0.00060),
        (-200, -3200, 700, 200, 0.30, 0.00060),
        (-150, -4400, 420, 200, 0.30, 0.00060),
    ],
    # high valley east from the saddle down into the Hofstetten basin head
    "kaltenjoch_east": [
        (-240, -2650, 815, 110, 0.24, 0.00060),
        (300, -2560, 470, 120, 0.22, 0.00060),
        (900, -2520, 380, 130, 0.22, 0.00060),
        (1700, -2500, 290, 160, 0.22, 0.00055),
        (2400, -2560, 252, 300, 0.20, 0.00045),
    ],
    # Hofstetten basin: broad flat floor, river flows south
    "hofstetten": [
        (2550, -3300, 300, 250, 0.30, 0.0005),
        (2420, -2600, 250, 450, 0.18, 0.00035),
        (2300, -1800, 215, 520, 0.14, 0.00030),
        (2260, -1000, 185, 520, 0.14, 0.00030),
        (2300, -560, 166, 400, 0.16, 0.00035),
        (2320, -320, 158, 200, 0.30, 0.00050),
    ],
    # Ilsbach gorge: narrow slot through the rock barrier between the basin and the lake
    "ilsbach_gorge": [
        (2320, -320, 156, 16, 1.5, 0.004),
        (2180, -20, 140, 10, 1.9, 0.004),
        (2100, 250, 108, 10, 1.9, 0.004),
        (2000, 500, 62, 10, 1.8, 0.004),
        (1880, 800, 15, 14, 1.5, 0.004),
        (1840, 960, -4, 30, 0.6, 0.002),
    ],
    # Mirrenwald: rolling forested hill country, a shallow basin
    "mirrenwald": [
        (-1350, 700, 20, 150, 0.10, 0.00025),
        (-1900, 150, 160, 250, 0.10, 0.00022),
        (-2400, -500, 330, 300, 0.10, 0.00022),
        (-2600, -1200, 480, 250, 0.12, 0.00025),
    ],
    # little side valley west of the lake (Mirrenwald loop comes down here)
    "westbach": [
        (-2560, 1430, 3, 140, 0.08, 0.0004),
        (-2800, 900, 60, 150, 0.12, 0.0004),
        (-3000, 300, 160, 150, 0.14, 0.0004),
        (-3150, -300, 330, 150, 0.16, 0.0004),
    ],
}

# Shore profile outside the lake: height = a*d + b*d^2 (d = distance from the shoreline);
# north shore gentle (village, Sonnhang), south shore a steep wall. Interpolated by z.
SHORE_NORTH = (0.055, 0.00021)
SHORE_SOUTH = (0.62, 0.00045)
LAKE_CENTRE = (-150.0, 1430.0)     # shore steepness blends by direction from here (north gentle, south steep)
# Vellhaven plateau: terrain blended toward y0 at the quay (z0) rising north at `grade`
VILLAGE_PLATEAU = dict(x=-470, z=610, rx=640, rz=300, y0=2.9, z0=792, grade=0.055)

# ----------------------------------------------------------------------------- regions (non-overlapping-ish; first match wins: small regions first)

REGIONS = [
    ("steinbogen", "Steinbogen", [(1950, -420), (2380, -420), (2380, 80), (1950, 80)]),
    ("vellhaven", "Vellhaven", [(-1000, 340), (-80, 340), (60, 560), (60, 860), (-1000, 860)]),
    ("lake_vellen", "Lake Vellen", LAKE),
    ("ilsbach", "Ilsbach", [(1650, 80), (2380, 80), (2600, 700), (2350, 1150), (1650, 1150), (1650, 700)]),
    ("kaltenjoch", "Kaltenjoch", [(-1100, -3700), (2200, -3700), (2200, -2200), (300, -2100), (100, -1400),
                                  (-750, -1400), (-1100, -2200)]),
    ("grauspitz", "Grauspitz", [(-3000, -4000), (-1100, -4000), (-1100, -2200), (-1500, -1900), (-3000, -2000)]),
    ("hofstetten", "Hofstetten", [(1650, -2200), (2200, -2200), (2200, -3700), (3950, -3700), (3950, 1200),
                                  (2600, 700), (2380, 80), (2380, -420), (1950, -420), (1650, -900)]),
    ("sonnhang", "Sonnhang", [(-80, 340), (-750, -1400), (100, -1400), (300, -2100), (1650, -2200),
                              (1650, -900), (1950, -420), (1950, 80), (1650, 80), (1650, 700), (60, 560)]),
    ("mirrenwald", "Mirrenwald", [(-3950, -2000), (-1500, -1900), (-1100, -2200), (-750, -1400), (-80, 340),
                                  (-1000, 340), (-1000, 860), (-2300, 1100), (-3950, 1500)]),
    ("seewand", "Seewand", [(-3950, 1500), (-2300, 1100), (-2420, 1480), (-2200, 1690), (-1300, 2050),
                            (300, 2100), (1450, 1870), (2080, 1420), (2350, 1150), (2600, 700), (3950, 1200),
                            (3950, 3950), (-3950, 3950)]),
]

# ----------------------------------------------------------------------------- roads
# Routes are smooth paths through control points (x, z, corner_radius). Corner radius 0 at the ends.
# Junction nodes are either fixed points or "snapped" onto an earlier route near a given point.
# Each route is split into roads (graph edges) at every node that lies on it.

NODES_FIXED = {
    "A": (-2660, 1440),     # west end of the lake loop (north/south lakeshore roads meet)
    "E": (2170, 1150),      # east end of the lake loop; Hofstetten valley road starts north
}
# name: (route, x, z) - snapped to the nearest sample of route
NODES_SNAP = {
    "N": ("north", -2330, 960),
    "K": ("north", -1500, 765),
    "B1": ("north", -980, 690),
    "B2": ("north", -800, 668),
    "C2": ("north", -520, 650),
    "C": ("north", -380, 648),
    "D1": ("north", -40, 668),
    "J1": ("pass", 30, -330),
    "L": ("pass", -560, -1180),
    "U1": ("pass", -330, 400),
    "H": ("pass", -240, -2650),
    "F": ("valley", 2495, -470),
    "T1": ("valley", 2470, -1150),
    "T2": ("valley", 2490, -1700),
    "T3": ("valley", 2530, -2250),
    "M": ("mirren", -2250, -450),
    "P1": ("promenade", -470, 786),
}

# Route definitions. kind/width/shoulder/markings per design 6.2. `bridges`: forced bridge spans as
# xz segments (the road between the two points nearest to them is a deck).
ROUTES = [
    dict(key="north", name="Vellen Lakeshore Road", kind="asphalt", width=7.0, shoulder=0.8,
         markings="center_dashed+edges", start="A", end="E", min_y=2.6, smooth=45,
         pts=[(-2660, 1440, 0), (-2620, 1300, 160), (-2420, 1030, 220), (-2120, 870, 320), (-1720, 790, 400),
              (-1300, 742, 400), (-980, 690, 250), (-700, 652, 300), (-380, 648, 400), (-40, 668, 300),
              (350, 720, 500), (800, 768, 700), (1250, 810, 600), (1600, 862, 220), (1790, 905, 300),
              (1905, 935, 220), (2030, 1000, 120), (2170, 1150, 0)],
         bridges=[((1780, 902), (1905, 935))]),
    dict(key="south", name="Seewand Road", kind="asphalt", width=6.0, shoulder=0.6,
         markings="center_solid+edges", start="E", end="A", min_y=8.0, smooth=35,
         pts=[(2170, 1150, 0), (2306, 1296, 200), (2270, 1540, 180), (2080, 1730, 200), (1800, 1920, 260),
              (1450, 2040, 300), (1080, 2120, 300), (650, 2180, 300), (200, 2215, 350), (-300, 2225, 350),
              (-800, 2210, 350), (-1300, 2155, 300), (-1720, 2050, 280), (-2080, 1900, 260), (-2380, 1730, 220),
              (-2701, 1584, 120), (-2660, 1440, 0)]),
    dict(key="valley", name="Hofstetten Valley Road", kind="asphalt", width=7.0, shoulder=0.8,
         markings="center_dashed+edges", start="E", end="G", smooth=45,
         pts=[(2170, 1150, 0), (2310, 1000, 150), (2560, 880, 250), (2700, 600, 300), (2620, 250, 350),
              (2500, -100, 500), (2470, -650, 900), (2480, -1500, 1200), (2560, -2100, 600), (2560, -2470, 0)]),
    dict(key="pass", name="Kaltenjoch Pass Road", kind="asphalt", width=6.5, shoulder=0.6,
         markings="center_dashed+edges", start="C", end="G", smooth=40,
         pts=[(-380, 648, 0), (-360, 560, 60), (-330, 400, 120), (-420, 160, 220), (-380, -80, 260),
              (-180, -260, 220), (20, -380, 200),
              # climbing traverse NE along the Sonnhang flank, first hairpin, back west across the valley
              (330, -580, 250), (600, -860, 250), (700, -1040, 14), (620, -1100, 14), (280, -980, 220),
              (-50, -990, 220), (-400, -1080, 200), (-560, -1180, 200), (-720, -1300, 200),
              # the hairpin stack on the valley head wall
              (-800, -1430, 14), (-720, -1490, 14), (-260, -1410, 200), (140, -1480, 14), (130, -1560, 14),
              (-330, -1650, 200), (-790, -1730, 14), (-770, -1820, 14), (-320, -1790, 160), (80, -1910, 14),
              (60, -1990, 14), (-400, -1990, 200), (-740, -2090, 14), (-700, -2170, 14), (-300, -2160, 160),
              (0, -2280, 14), (-40, -2360, 14), (-360, -2420, 160), (-430, -2540, 120),
              (-240, -2650, 140),
              # east ramp: down the high valley to Hofstetten, three hairpins
              (250, -2930, 300), (900, -3110, 400), (1700, -3200, 14), (1720, -3120, 14), (950, -2980, 300),
              (350, -2840, 14), (360, -2760, 14), (900, -2660, 350), (1500, -2700, 400), (2000, -2780, 350),
              (2350, -2800, 200), (2560, -2650, 150), (2560, -2470, 0)]),
    dict(key="connector", name="Steinbogen Road", kind="asphalt", width=6.5, shoulder=0.6,
         markings="center_dashed+edges", start="J1", end="F", smooth=40,
         pts=[(20, -380, 0), (330, -400, 250), (700, -340, 350), (1100, -250, 400), (1500, -120, 400),
              (1850, -24, 700), (2010, -20, 900), (2290, -20, 150), (2380, -110, 150), (2400, -380, 150),
              (2495, -470, 0)],
         bridges=[((2030, -20), (2290, -20))], viaduct=True, deck=205.0),
    dict(key="mirren", name="Mirrenwald Forest Road", kind="gravel", width=4.5, shoulder=0.4,
         markings="none", start="K", end="L", smooth=30,
         pts=[(-1500, 765, 0), (-1560, 600, 120), (-1780, 380, 150), (-1850, 80, 180), (-2050, -180, 150),
              (-2250, -450, 150), (-2050, -700, 160), (-1650, -820, 200), (-1250, -1000, 200), (-900, -1150, 150),
              (-560, -1180, 0)]),
    dict(key="mirren_w", name="Mirrenwald Forest Road", kind="gravel", width=4.5, shoulder=0.4,
         markings="none", start="M", end="N", smooth=30,
         pts=[(-2250, -450, 0), (-2600, -550, 150), (-2950, -400, 200), (-3050, -50, 200), (-2850, 350, 180),
              (-2600, 650, 160), (-2400, 820, 100), (-2330, 960, 0)]),
    dict(key="promenade", name="Seepromenade", kind="cobble", width=5.0, shoulder=0.3,
         markings="none", start="B1", end="D1", min_y=2.4, smooth=12,
         pts=[(-980, 690, 0), (-900, 740, 40), (-780, 772, 60), (-600, 784, 120), (-470, 786, 150),
              (-300, 784, 120), (-170, 770, 60), (-90, 735, 40), (-40, 668, 0)]),
    dict(key="kirchgasse", name="Kirchgasse", kind="cobble", width=5.0, shoulder=0.3,
         markings="none", start="P1", end="C2", smooth=10,
         pts=[(-470, 786, 0), (-480, 740, 30), (-520, 700, 30), (-520, 650, 0)]),
    dict(key="obergasse", name="Obergasse", kind="asphalt", width=5.0, shoulder=0.4,
         markings="none", start="B2", end="U1", smooth=15,
         pts=[(-800, 668, 0), (-790, 600, 40), (-700, 520, 80), (-560, 470, 120), (-430, 430, 80),
              (-330, 400, 0)]),
    dict(key="farm1", name="Farm track", kind="dirt", width=3.5, shoulder=0.3, markings="none",
         start="T1", end="X1", smooth=15,
         pts=[(2470, -1150, 0), (2700, -1150, 80), (2950, -1080, 100), (3150, -1100, 0)]),
    dict(key="farm2", name="Farm track", kind="dirt", width=3.5, shoulder=0.3, markings="none",
         start="T2", end="X2", smooth=15,
         pts=[(2490, -1700, 0), (2250, -1720, 80), (2000, -1650, 120), (1850, -1450, 100), (1880, -1200, 0)]),
    dict(key="farm3", name="Farm track", kind="dirt", width=3.5, shoulder=0.3, markings="none",
         start="T3", end="X3", smooth=15,
         pts=[(2530, -2250, 0), (2800, -2250, 80), (3050, -2150, 120), (3200, -1950, 0)]),
    dict(key="grauspitz", name="Grauspitz Road", kind="gravel", width=4.0, shoulder=0.3, markings="none",
         start="H", end="V", smooth=20,
         pts=[(-240, -2650, 0), (-420, -2760, 80), (-620, -2780, 14), (-600, -2860, 14), (-380, -2900, 120),
              (-470, -3050, 14), (-560, -3020, 14), (-760, -2960, 120), (-980, -3010, 0)]),
]
# node "G" is the end of both "pass" and "valley"; X1..X3 and V are dead ends
DEAD_ENDS = ["X1", "X2", "X3", "V"]

# ----------------------------------------------------------------------------- river

RIVER = dict(name="Ilsbach", width_valley=7.0, width_gorge=6.0, width_mouth=12.0,
             pts=[(2600, -3400), (2450, -2900), (2350, -2400), (2260, -1900), (2300, -1400), (2230, -900),
                  (2290, -500), (2300, -150), (2150, 150), (2000, 500), (1880, 800), (1845, 960), (1830, 1010)])

# ----------------------------------------------------------------------------- village plan (Vellhaven)

# The cobbled square: centre and half size
SQUARE = dict(x=-470, z=725, hx=38, hz=28)

# Built-up core of the village (houses are placed only inside it)
VILLAGE_CORE = [(-900, 500), (-150, 470), (-60, 640), (-60, 830), (-900, 830)]

# Hand-placed special buildings: (asset, x, z, heading_deg) (heading: front door direction, 0 = +Z south)
VILLAGE_SPECIAL = [
    ("church", -560, 575, 180),
    ("hotel_lake", -230, 742, 0),
    ("cafe_lake", -398, 752, 0),
    ("fountain_village", -470, 722, 0),
]

# ----------------------------------------------------------------------------- viewpoints, fast travel

VIEWPOINTS = [
    # id, name, (x, z) near a road, lookAt (x, z) ; heights resolved by the builder
    ("v1", "Seeblick", (-260, -330), (300, 1500)),
    ("v2", "Grauspitz summit", (-980, -3010), (-1480, -3120)),
    ("v3", "Kaltenjoch saddle", (-230, -2600), (-300, -900)),
    ("v4", "Steinbogen gorge", (1960, -22), (2140, 300)),
    ("v5", "Hofstetten fields", (2470, -1100), (2500, -2200)),
    ("v6", "Seewand cliffs", (200, 2215), (-600, 900)),
    ("v7", "Harbour mole", (-470, 786), (500, 1600)),
    ("v8", "Mirrenwald clearing", (-2250, -450), (-1200, 800)),
    ("v9", "Ilsbach mouth", (2030, 1000), (1880, 700)),
    ("v10", "Hairpin balcony", (60, -1490), (-300, 600)),
    ("v11", "West bay", (-2600, 1240), (-800, 1500)),
    ("v12", "Kaltenjoch east", (1000, -2700), (2500, -1500)),
]
