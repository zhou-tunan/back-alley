// Layout of the shooting range. The map is a square: the original alley is its west strip and the range
// fills the yard to the east, so everything here is in world metres (x east, z south, y up).
// The level builder (walls, counters, rooms) and the dummy module (targets, screens, ammo) both read this,
// which is what keeps the targets lined up with their windows.

export const YARD = { west: -2.5, east: 15.5, north: -9, south: 9 };

// Firing line: a wall across the yard with five windows, modelled on the Delta Force range. Shooters stand
// on the alley side, the target field is everything east of the wall, and both ends are open so you can walk
// out of the firing positions. Window 4 sits lower, for shooting crouched.
export const RANGE = {
  wall: { x: 2.5, thickness: 0.3, height: 2.7, zMin: -7.0, zMax: 9.0 },
  window: { width: 1.6, lintel: 2.15 },
  windows: [
    { id: 1, z: -5.6, sill: 1.0 },
    { id: 2, z: -2.8, sill: 1.0 },
    { id: 3, z: 0.0, sill: 1.0 },
    { id: 4, z: 2.8, sill: 0.55 },
    { id: 5, z: 5.6, sill: 1.0 },
  ],
  // A cabinet under each window, on the shooter's side.
  counter: { depth: 0.42 },
  // Two training rooms in the north-east corner, built against the facades.
  rooms: { xMin: 11.3, xMax: YARD.east, zMin: YARD.north, zSplit: -5.8, zMax: -2.8, height: 2.7, roof: 0.14, thickness: 0.2 },
  // Where the fire escape hangs on the east wall (centre of its deck).
  fireEscapeZ: 5.0,
};

export const ROOMS = {
  door: { z0: -7.9, z1: -6.9, top: 2.1 }, // room A, west wall
  westWindow: { z0: -4.9, z1: -3.7, sill: 0.95, top: 2.05 }, // room B, west wall
  innerDoor: { x0: 13.9, x1: 14.9, top: 2.1 }, // between the rooms
  southWindow: { x0: 12.0, x1: 13.4, sill: 0.95, top: 2.05 }, // room B, south wall
  // Left open in the roof, as a hole to throw through.
  roofHole: { x0: 12.5, x1: 13.7, z0: -7.9, z1: -6.7 },
};

// The five lanes behind the windows. Windows 1 and 2 hold a fixed dummy whose distance the screen cycles;
// windows 3 to 5 hold a dummy that runs on a rail, with the screen choosing how it moves.
// `distance` is measured from the firing line.
// Distances stop short of the training rooms: a dummy knocked flat at the far setting still has to fit.
export const LANES = [
  { window: 1, distances: [3.5, 5.5, 7.0], distance: 3.5 },
  { window: 2, distances: [3.5, 5.5, 7.0], distance: 7.0 },
  { window: 3, distance: 9.0, travel: 1.0 },
  { window: 4, distance: 10.3, travel: 1.0 },
  { window: 5, distance: 10.6, travel: 0.8 },
];

export const MOVES = [
  { key: 'regular-slow', label: 'REGULAR · SLOW', mode: 'regular', speed: 0.8 },
  { key: 'regular-medium', label: 'REGULAR · MEDIUM', mode: 'regular', speed: 1.6 },
  { key: 'regular-fast', label: 'REGULAR · FAST', mode: 'regular', speed: 2.6 },
  { key: 'random-medium', label: 'RANDOM · MEDIUM', mode: 'random', speed: 1.6 },
  { key: 'still', label: 'STILL', mode: 'still', speed: 0 },
];

// The roof over the whole yard: steel trusses spanning west to east, purlins along them, and a sheet with
// skylights left open. The skylights are the only places where rain still comes down, so they sit over the
// firing positions and over the middle of the target field.
export const ROOF = {
  sheet: { bottom: 8.96, top: 9.0 },
  truss: { bottom: 8.2, top: 8.85, z: [-7.5, -4.5, -1.5, 1.5, 4.5, 7.5], panel: 1.5 },
  skylights: [
    { x0: -1.7, x1: 1.7, z0: -7.2, z1: -4.0 },
    { x0: -1.7, x1: 1.7, z0: -1.6, z1: 1.6 },
    { x0: -1.7, x1: 1.7, z0: 4.0, z1: 7.2 },
    { x0: 6.0, x1: 9.0, z0: -4.2, z1: -1.2 },
    { x0: 6.0, x1: 9.0, z0: 1.2, z1: 4.2 },
  ],
};

export const firingFace = () => RANGE.wall.x - RANGE.wall.thickness / 2;

// The settings screen to the right of a window, and the ammo box on the cabinet to its left.
export const screenSpot = (window) => ({ x: firingFace() - 0.035, y: 1.45, z: window.z + RANGE.window.width / 2 + 0.3 });
export const ammoSpot = (window) => ({ x: firingFace() - RANGE.counter.depth / 2, y: window.sill, z: window.z - RANGE.window.width / 2 + 0.24 });

export const windowById = (id) => RANGE.windows.find((window) => window.id === id);
