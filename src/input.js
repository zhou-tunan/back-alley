// Keyboard and mouse state with pointer lock. Presses are edge-triggered and stay queued until consumed.

const PREVENT = new Set(['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab']);

export function createInput(canvas) {
  const keys = new Set();
  const presses = new Set();
  const buttons = new Set();
  const clicks = new Set();
  const lockListeners = [];
  let lookX = 0;
  let lookY = 0;
  let locked = false;

  const setLocked = (value) => {
    if (locked === value) return;
    locked = value;
    if (!value) {
      keys.clear();
      buttons.clear();
      presses.clear();
      clicks.clear();
    }
    for (const listener of lockListeners) listener(value);
  };

  window.addEventListener('keydown', (event) => {
    if (locked && PREVENT.has(event.code)) event.preventDefault();
    if (event.repeat) return;
    keys.add(event.code);
    presses.add(event.code);
  });
  window.addEventListener('keyup', (event) => keys.delete(event.code));
  window.addEventListener('blur', () => {
    keys.clear();
    buttons.clear();
  });

  canvas.addEventListener('mousedown', (event) => {
    if (!locked) return;
    buttons.add(event.button);
    clicks.add(event.button);
    event.preventDefault();
  });
  window.addEventListener('mouseup', (event) => buttons.delete(event.button));
  canvas.addEventListener('contextmenu', (event) => event.preventDefault());
  document.addEventListener('mousemove', (event) => {
    if (!locked) return;
    // Some browsers report a single huge delta when the pointer warps; drop those.
    if (Math.abs(event.movementX) > 400 || Math.abs(event.movementY) > 400) return;
    lookX += event.movementX;
    lookY += event.movementY;
  });
  document.addEventListener('pointerlockchange', () => setLocked(document.pointerLockElement === canvas));
  document.addEventListener('pointerlockerror', () => setLocked(false));

  return {
    get locked() {
      return locked;
    },
    async requestLock() {
      if (locked || !canvas.requestPointerLock) return;
      try {
        // Raw input where the browser offers it; the plain lock is the fallback.
        await canvas.requestPointerLock({ unadjustedMovement: true });
      } catch {
        try {
          await canvas.requestPointerLock();
        } catch {
          setLocked(false);
        }
      }
    },
    exitLock() {
      if (document.pointerLockElement === canvas) document.exitPointerLock();
    },
    onLockChange(listener) {
      lockListeners.push(listener);
    },
    down: (code) => keys.has(code),
    hit: (code) => presses.delete(code),
    button: (index) => buttons.has(index),
    click: (index) => clicks.delete(index),
    look() {
      const result = { x: lookX, y: lookY };
      lookX = 0;
      lookY = 0;
      return result;
    },
  };
}
