export const QUALITY = {
  low: {
    label: 'Low',
    maxPixels: 1280 * 720,
    ao: false,
    aoSamples: 8,
    aoHalfRes: true,
    reflection: 0,
    shadowSize: 1024,
    rain: 2500,
    smaa: false,
    bloom: true,
  },
  medium: {
    label: 'Medium',
    maxPixels: 1600 * 900,
    ao: true,
    aoSamples: 8,
    aoHalfRes: true,
    reflection: 0.5,
    shadowSize: 1024,
    rain: 4500,
    smaa: true,
    bloom: true,
  },
  high: {
    label: 'High',
    maxPixels: 1920 * 1080,
    ao: true,
    aoSamples: 12,
    aoHalfRes: true,
    reflection: 0.5,
    shadowSize: 2048,
    rain: 7000,
    smaa: true,
    bloom: true,
  },
  ultra: {
    label: 'Ultra',
    maxPixels: 2560 * 1440,
    ao: true,
    aoSamples: 16,
    aoHalfRes: false,
    reflection: 0.75,
    shadowSize: 2048,
    rain: 9000,
    smaa: true,
    bloom: true,
  },
};

export const DEFAULT_QUALITY = 'high';

// Dynamic resolution: scale the internal render size between these bounds to hold the target frame time.
export const DYNAMIC_RES = {
  minScale: 0.5,
  maxScale: 1,
  targetFps: 30,
  step: 0.05,
  interval: 0.75,
};

export const PLAYER = {
  eyeHeight: 1.68,
  crouchEyeHeight: 1.05,
  radius: 0.32,
  height: 1.8,
  walkSpeed: 3.4,
  sprintSpeed: 5.6,
  crouchSpeed: 1.6,
  jumpSpeed: 4.6,
  gravity: 15,
  sensitivity: 0.0022,
};

export const WEAPON = {
  magazineSize: 8,
  fireInterval: 0.16,
  damage: 34,
  impulse: 4.5,
  range: 120,
};

// The range dummies: a hit takes health off, and a dummy that runs out of it is knocked flat, lies there for
// a moment and is then slowly wound back up to its feet.
export const DUMMY = {
  health: 100,
  // Damage multiplier for the head.
  headshot: 2.2,
  // Seconds spent lying down, and seconds taken to stand back up.
  downTime: 1.4,
  riseTime: 2.8,
  // How hard a tip-over accelerates (rad/s² at the horizontal), and the kick it starts with.
  fallAccel: 11,
  fallKick: 1.4,
  // The flinch from a hit that does not knock it down: impulse (rad/s) and the spring that pulls it back.
  flinch: 1.5,
  flinchStiffness: 90,
  flinchDamping: 9,
  // Seconds a hit keeps the dummy lit up.
  flash: 0.12,
  // How close you have to be to use a settings screen or an ammo box, and how squarely you must face it.
  reach: 1.7,
  facing: 0.45,
};

// The fire-escape ladder. Speeds are metres per second along the rungs; there is no sprinting on a ladder.
export const LADDER = {
  climbUpSpeed: 1.15,
  climbDownSpeed: 1.3,
  // How quickly the climb speed follows the keys (1/s).
  response: 9,
  // How far from the ladder the prompt appears, and how long getting on and off takes (seconds).
  reach: 1.15,
  mountTime: 0.34,
  // Where the hands hold, as a height above the feet: around eye level, so both stay in view.
  handHeight: 1.68,
  // Push-off when jumping away from the ladder.
  jumpOffSpeed: 2.6,
  jumpOffUp: 2.4,
};
