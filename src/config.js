export const QUALITY = {
  low: {
    label: 'Low',
    maxPixels: 1280 * 720,
    ao: false,
    aoSamples: 8,
    aoHalfRes: true,
    reflection: 0,
    shadowSize: 1024,
    rain: 1500,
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
    rain: 3000,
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
    rain: 5000,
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
    rain: 8000,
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
