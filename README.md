Product Spec — Inside the Yurt
A web-based 3D walkthrough experience of traditional Central Asian nomadic dwellings — the Kyrgyz Boz Üy and the Kazakh Kiyiz Üy.

1. 3D Yurt Experience
Scene & Environment

Full-screen Three.js canvas with a Central Asian steppe setting
Golden earthy ground plane, blue sky, atmospheric fog
Distant mountain silhouettes and scattered dry grass clumps
Warm golden-hour directional lighting with hemisphere sky/ground fill
Procedural Yurts

Two fully procedural yurts built from Three.js geometry — no external model files:

Feature	Kyrgyz Yurt (Boz Üy)	Kazakh Yurt (Kiyiz Üy)
Wall radius	4.0 m (wider)	3.5 m
Wall height	1.55 m (lower)	1.9 m (taller)
Roof	Steep dome (3.2 m)	Flatter dome (2.4 m)
Crown ring	Large Tunduk (0.78 m)	Smaller Shangrak (0.62 m)
Felt color	Warm white	Cream/off-white
Decorative trim	Dark red bands	Orange triple bands
Interior rug	Red with blue center	Blue with orange center
Both yurts include: roof rafters (uuk), wooden door frame, dark interior, central firepit with flickering fire light, and interactive hotspot triggers.

First-Person Walkthrough

Players explore in first-person using WASD + mouse look (PointerLockControls)
Sprint with Shift, look with locked mouse pointer
Cylindrical collision detection — players cannot walk through yurt walls
Door openings allow entry and exit into each yurt
Camera held at realistic eye height (1.7 m)
Interactive Hotspots

Each yurt has 4 clickable cultural hotspots:

Crown Ring (Tunduk / Shangrak)
Central Hearth (Ortosu / Oshak)
Yurt Door (Eshik / Esik)
Lattice Walls (Kerege / Kerege)
Press E while aiming at a hotspot to open an info panel with the part's name in local script, cultural significance, and historical context.

UI & HUD

Atmospheric landing screen with Tunduk SVG symbol and begin button
Crosshair changes color and scales when aiming at interactive objects
Floating yurt name labels fade in as player approaches
Slide-in info panel from right edge with local name + cultural description
Pause overlay on ESC with resume button
Persistent controls reminder at bottom-left
