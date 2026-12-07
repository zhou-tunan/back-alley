// Every sound is synthesised with WebAudio: no audio files. Each call is a no-op until unlock() has run
// (browsers only allow audio after a user gesture).

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// Background music: a rendered seamless loop, kept well under the rain and the gunfire.
const MUSIC_URL = `${import.meta.env.BASE_URL}assets/audio/alley_bgm.mp3`;
const MUSIC_LEVEL = 0.4;

export function createAudio() {
  let ctx = null;
  let master = null;
  let dry = null;
  let reverb = null;
  let noise = null;
  let rain = null;
  let music = null;
  let lastCasing = 0;
  const listener = { x: 0, y: 0, z: 0, rightX: 1, rightZ: 0 };

  function makeNoise(seconds) {
    const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    return buffer;
  }

  // A narrow alley: a few hard early reflections off the walls, then a darkening tail.
  function makeImpulse(seconds) {
    const length = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let channel = 0; channel < 2; channel++) {
      const data = buffer.getChannelData(channel);
      let low = 0;
      for (let i = 0; i < length; i++) {
        const t = i / ctx.sampleRate;
        const white = Math.random() * 2 - 1;
        low += (white - low) * (0.75 - 0.6 * Math.min(t / seconds, 1)); // tail gets darker
        data[i] = low * Math.exp(-t * 3.4) * 0.9;
      }
      for (const [delay, gain] of [[0.011, 0.8], [0.023, 0.6], [0.037, 0.5], [0.058, 0.35], [0.083, 0.25]]) {
        const at = Math.floor((delay + channel * 0.0017) * ctx.sampleRate);
        data[at] += gain * (channel ? -1 : 1);
      }
    }
    return buffer;
  }

  function init() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;
    ctx = new AudioCtx();
    master = ctx.createGain();
    master.gain.value = 0.8;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -9;
    limiter.knee.value = 6;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.18;
    master.connect(limiter);
    limiter.connect(ctx.destination);
    dry = ctx.createGain();
    dry.connect(master);
    reverb = ctx.createConvolver();
    reverb.buffer = makeImpulse(2.1);
    const wet = ctx.createGain();
    wet.gain.value = 0.55;
    reverb.connect(wet);
    wet.connect(master);
    noise = makeNoise(2);
    return true;
  }

  function route(node, pan, send) {
    const panner = ctx.createStereoPanner();
    panner.pan.value = pan;
    node.connect(panner);
    panner.connect(dry);
    if (send > 0) {
      const sendGain = ctx.createGain();
      sendGain.gain.value = send;
      panner.connect(sendGain);
      sendGain.connect(reverb);
    }
  }

  // The loop points are trimmed to the first and last audible samples, so the padding an MP3 encoder adds
  // at both ends does not leave a gap where the music restarts.
  function audibleBounds(buffer) {
    const data = buffer.getChannelData(0);
    const threshold = 0.003;
    let start = 0;
    let end = data.length - 1;
    while (start < data.length && Math.abs(data[start]) < threshold) start += 1;
    while (end > start && Math.abs(data[end]) < threshold) end -= 1;
    return { start: start / buffer.sampleRate, end: (end + 1) / buffer.sampleRate };
  }

  async function loadMusic() {
    const response = await fetch(MUSIC_URL);
    if (!response.ok) throw new Error(`${MUSIC_URL} -> ${response.status}`);
    return ctx.decodeAudioData(await response.arrayBuffer());
  }

  function envelope(param, t, attack, peak, decay) {
    param.setValueAtTime(0.0001, t);
    param.exponentialRampToValueAtTime(Math.max(peak, 0.0002), t + attack);
    param.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  }

  function burst({ type = 'bandpass', freq = 1000, freqTo = null, q = 1, gain = 0.3, attack = 0.002, decay = 0.1, send = 0.25, pan = 0, when = 0 }) {
    if (!ctx) return;
    const t = ctx.currentTime + when;
    const source = ctx.createBufferSource();
    source.buffer = noise;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(freq, t);
    if (freqTo) filter.frequency.exponentialRampToValueAtTime(freqTo, t + attack + decay);
    const amp = ctx.createGain();
    envelope(amp.gain, t, attack, gain, decay);
    source.connect(filter);
    filter.connect(amp);
    route(amp, pan, send);
    source.start(t, Math.random() * 1.5, attack + decay + 0.05);
  }

  function tone({ freq, freqTo = null, type = 'sine', gain = 0.2, attack = 0.002, decay = 0.1, send = 0.2, pan = 0, when = 0 }) {
    if (!ctx) return;
    const t = ctx.currentTime + when;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (freqTo) osc.frequency.exponentialRampToValueAtTime(freqTo, t + attack + decay);
    const amp = ctx.createGain();
    envelope(amp.gain, t, attack, gain, decay);
    osc.connect(amp);
    route(amp, pan, send);
    osc.start(t);
    osc.stop(t + attack + decay + 0.05);
  }

  // Where a world-space sound sits for the listener: stereo pan from the camera's right vector, level by distance.
  function place(position) {
    if (!position) return { pan: 0, gain: 1 };
    const dx = position.x - listener.x;
    const dy = position.y - listener.y;
    const dz = position.z - listener.z;
    const distance = Math.hypot(dx, dy, dz);
    return {
      pan: clamp(((dx * listener.rightX + dz * listener.rightZ) / Math.max(distance, 0.6)) * 0.85, -1, 1),
      gain: 1 / (1 + distance * 0.2),
    };
  }

  return {
    unlock() {
      if (!ctx && !init()) return;
      if (ctx.state === 'suspended') ctx.resume();
    },
    setVolume(value) {
      if (master) master.gain.value = value;
    },
    setListener(position, rightX, rightZ) {
      listener.x = position.x;
      listener.y = position.y;
      listener.z = position.z;
      listener.rightX = rightX;
      listener.rightZ = rightZ;
    },

    startRain() {
      if (!ctx || rain) return;
      const layer = (type, freq, q, gain, pan) => {
        const source = ctx.createBufferSource();
        source.buffer = noise;
        source.loop = true;
        source.playbackRate.value = 0.8 + Math.random() * 0.4;
        const filter = ctx.createBiquadFilter();
        filter.type = type;
        filter.frequency.value = freq;
        filter.Q.value = q;
        const amp = ctx.createGain();
        amp.gain.value = 0;
        amp.gain.linearRampToValueAtTime(gain, ctx.currentTime + 2);
        const panner = ctx.createStereoPanner();
        panner.pan.value = pan;
        source.connect(filter);
        filter.connect(amp);
        amp.connect(panner);
        panner.connect(master);
        source.start(0, Math.random() * 1.5);
        return source;
      };
      rain = [
        layer('highpass', 3200, 0.5, 0.035, -0.5),
        layer('bandpass', 5200, 0.5, 0.06, 0.5),
        layer('lowpass', 380, 0.7, 0.09, 0),
        layer('bandpass', 1500, 0.8, 0.025, 0.15),
      ];
    },

    startMusic() {
      if (!ctx || music) return;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      gain.connect(master);
      music = { gain, source: null };
      loadMusic()
        .then((buffer) => {
          const { start, end } = audibleBounds(buffer);
          const source = ctx.createBufferSource();
          source.buffer = buffer;
          source.loop = true;
          source.loopStart = start;
          source.loopEnd = end;
          source.connect(gain);
          const t = ctx.currentTime;
          gain.gain.setValueAtTime(0, t);
          gain.gain.linearRampToValueAtTime(MUSIC_LEVEL, t + 4);
          source.start(t, start);
          music.source = source;
        })
        // Music is a nicety: a missing or undecodable file must not interrupt the game.
        .catch((error) => console.info('background music unavailable:', error?.message ?? error));
    },

    shot() {
      burst({ type: 'highpass', freq: 1800, gain: 0.9, decay: 0.05, send: 0.5 });
      burst({ type: 'lowpass', freq: 1200, freqTo: 260, gain: 0.85, decay: 0.24, send: 0.6 });
      tone({ freq: 165, freqTo: 44, gain: 0.9, decay: 0.15, send: 0.3 });
      burst({ type: 'bandpass', freq: 650, q: 0.6, gain: 0.22, decay: 0.7, send: 1.2 });
      burst({ type: 'bandpass', freq: 2600, q: 2, gain: 0.08, decay: 0.02, when: 0.06, send: 0.1 });
    },
    dryFire() {
      burst({ type: 'bandpass', freq: 3200, q: 3, gain: 0.22, decay: 0.02, send: 0.1 });
      tone({ freq: 1700, gain: 0.05, decay: 0.02, send: 0.1 });
    },
    magOut() {
      burst({ type: 'bandpass', freq: 1500, q: 2.5, gain: 0.3, decay: 0.06, send: 0.15 });
      tone({ freq: 340, freqTo: 190, gain: 0.12, decay: 0.06, send: 0.1 });
    },
    magIn() {
      burst({ type: 'bandpass', freq: 2300, q: 3, gain: 0.28, decay: 0.03, send: 0.15 });
      burst({ type: 'bandpass', freq: 1300, q: 2, gain: 0.4, decay: 0.05, when: 0.07, send: 0.15 });
      tone({ freq: 250, freqTo: 150, gain: 0.16, decay: 0.05, when: 0.07, send: 0.1 });
    },
    slideRack() {
      burst({ type: 'bandpass', freq: 2700, q: 1.5, gain: 0.34, decay: 0.05, send: 0.2 });
      burst({ type: 'bandpass', freq: 1700, q: 1.2, gain: 0.42, decay: 0.07, when: 0.1, send: 0.25 });
      tone({ freq: 160, freqTo: 90, gain: 0.2, decay: 0.06, when: 0.1, send: 0.1 });
    },

    casing(position, speed) {
      if (!ctx || ctx.currentTime - lastCasing < 0.035) return;
      lastCasing = ctx.currentTime;
      const { pan, gain } = place(position);
      const level = clamp(speed * 0.03, 0.01, 0.09) * gain;
      for (let i = 0; i < 3; i++) {
        tone({ freq: 5200 + Math.random() * 2400, gain: level * (1 - i * 0.3), decay: 0.05 + Math.random() * 0.07, when: i * 0.045 + Math.random() * 0.02, pan, send: 0.3 });
      }
    },

    impact(surface, position) {
      const { pan, gain } = place(position);
      if (surface === 'metal' || surface === 'steel') {
        burst({ type: 'highpass', freq: 4200, gain: 0.3 * gain, decay: 0.03, pan, send: 0.3 });
        for (const [freq, decay, level] of [[840, 0.22, 0.1], [1390, 0.18, 0.08], [2230, 0.14, 0.06], [3170, 0.1, 0.05]]) {
          tone({ freq: freq * (0.94 + Math.random() * 0.12), gain: level * gain, decay, pan, send: 0.5 });
        }
      } else if (surface === 'wood') {
        tone({ freq: 270, freqTo: 165, gain: 0.4 * gain, decay: 0.08, pan, send: 0.25 });
        burst({ type: 'bandpass', freq: 950, q: 1, gain: 0.4 * gain, decay: 0.05, pan, send: 0.25 });
      } else if (surface === 'glass') {
        tone({ freq: 3100 + Math.random() * 500, gain: 0.08 * gain, decay: 0.1, pan, send: 0.4 });
        tone({ freq: 4700 + Math.random() * 600, gain: 0.05 * gain, decay: 0.07, pan, send: 0.4 });
        burst({ type: 'highpass', freq: 5000, gain: 0.22 * gain, decay: 0.06, pan, send: 0.3 });
      } else if (surface === 'rubber') {
        tone({ freq: 115, freqTo: 68, gain: 0.45 * gain, decay: 0.1, pan, send: 0.15 });
        burst({ type: 'lowpass', freq: 520, gain: 0.3 * gain, decay: 0.05, pan, send: 0.15 });
      } else {
        burst({ type: 'lowpass', freq: 1900, freqTo: 500, gain: 0.5 * gain, decay: 0.08, pan, send: 0.35 });
        tone({ freq: 185, freqTo: 85, gain: 0.3 * gain, decay: 0.06, pan, send: 0.2 });
        burst({ type: 'highpass', freq: 3200, gain: 0.1 * gain, decay: 0.16, when: 0.02, pan, send: 0.3 });
      }
    },

    gong(position, strength = 1) {
      const { pan, gain } = place(position);
      const level = clamp(strength, 0.2, 1.5) * gain;
      const base = 505 + Math.random() * 14;
      const partials = [[1, 1.5, 0.2], [1.48, 1.2, 0.13], [2.09, 0.9, 0.1], [2.76, 0.65, 0.07], [3.58, 0.45, 0.05], [4.31, 0.3, 0.035]];
      for (const [ratio, decay, amp] of partials) {
        tone({ freq: base * ratio, gain: amp * level, decay, pan, send: 0.7 });
        tone({ freq: base * ratio * 1.004, gain: amp * level * 0.6, decay: decay * 0.9, pan, send: 0.7 });
      }
      burst({ type: 'highpass', freq: 3800, gain: 0.3 * level, decay: 0.025, pan, send: 0.4 });
    },

    glassBreak(position) {
      const { pan, gain } = place(position);
      burst({ type: 'highpass', freq: 2600, gain: 0.75 * gain, decay: 0.08, pan, send: 0.5 });
      burst({ type: 'highpass', freq: 6200, gain: 0.16 * gain, decay: 0.45, when: 0.03, pan, send: 0.5 });
      for (let i = 0; i < 11; i++) {
        tone({ freq: 2400 + Math.random() * 5200, gain: (0.03 + Math.random() * 0.06) * gain, decay: 0.04 + Math.random() * 0.16, when: Math.random() * 0.4, pan, send: 0.5 });
      }
    },

    step(speed, crouching) {
      const level = (crouching ? 0.35 : 1) * clamp(speed / 3.4, 0.4, 1.5);
      const pan = Math.random() * 0.3 - 0.15;
      burst({ type: 'lowpass', freq: 850, gain: 0.13 * level, decay: 0.07, pan, send: 0.2 });
      burst({ type: 'bandpass', freq: 2900, q: 0.7, gain: 0.05 * level, decay: 0.1, when: 0.01, pan, send: 0.2 });
    },
    land(speed) {
      const level = clamp(speed / 6, 0.3, 1.2);
      burst({ type: 'lowpass', freq: 520, gain: 0.32 * level, decay: 0.13, send: 0.25 });
      burst({ type: 'bandpass', freq: 2700, q: 0.7, gain: 0.08 * level, decay: 0.14, when: 0.01, send: 0.25 });
    },
    jump() {
      burst({ type: 'bandpass', freq: 520, q: 0.8, gain: 0.05, decay: 0.08, send: 0.1 });
    },
    creak(position) {
      const { pan, gain } = place(position);
      tone({ freq: 640, freqTo: 590, gain: 0.03 * gain, attack: 0.08, decay: 0.3, pan, send: 0.5 });
      tone({ freq: 965, freqTo: 910, gain: 0.02 * gain, attack: 0.08, decay: 0.26, pan, send: 0.5 });
    },
    // A hand closing on a steel rung.
    rung(position) {
      const { pan, gain } = place(position);
      burst({ type: 'bandpass', freq: 1700 + Math.random() * 500, q: 5, gain: 0.2 * gain, decay: 0.08, pan, send: 0.45 });
      tone({ freq: 380 + Math.random() * 70, freqTo: 330, gain: 0.06 * gain, decay: 0.2, pan, send: 0.45 });
    },
    crackle(position) {
      const { pan, gain } = place(position);
      burst({ type: 'highpass', freq: 1800 + Math.random() * 2000, gain: 0.12 * gain, decay: 0.012 + Math.random() * 0.02, pan, send: 0.15 });
    },

    // A bullet into a range dummy's shell: a dull plastic knock, sharper when it is the head.
    thud(position, head = false) {
      const { pan, gain } = place(position);
      tone({ freq: head ? 420 : 230, freqTo: head ? 250 : 120, gain: 0.4 * gain, decay: 0.09, pan, send: 0.3 });
      burst({ type: 'bandpass', freq: head ? 1900 : 900, q: 1.2, gain: 0.35 * gain, decay: 0.05, pan, send: 0.3 });
      if (head) tone({ freq: 2100, gain: 0.06 * gain, decay: 0.12, pan, send: 0.5 });
    },
    // A dummy going over and hitting the ground on its hinge.
    knockdown(position) {
      const { pan, gain } = place(position);
      tone({ freq: 120, freqTo: 52, gain: 0.7 * gain, decay: 0.2, pan, send: 0.4 });
      burst({ type: 'lowpass', freq: 700, freqTo: 200, gain: 0.6 * gain, decay: 0.16, pan, send: 0.4 });
      burst({ type: 'bandpass', freq: 2400, q: 2, gain: 0.2 * gain, decay: 0.05, when: 0.05, pan, send: 0.4 });
      burst({ type: 'bandpass', freq: 1500, q: 2, gain: 0.1 * gain, decay: 0.06, when: 0.16, pan, send: 0.4 });
    },
    // The motor that winds a target back up.
    servo(position, seconds = 1) {
      const { pan, gain } = place(position);
      const level = 0.035 * gain;
      tone({ type: 'sawtooth', freq: 150, freqTo: 260, gain: level, attack: 0.08, decay: seconds, pan, send: 0.35 });
      tone({ type: 'square', freq: 301, freqTo: 520, gain: level * 0.4, attack: 0.08, decay: seconds, pan, send: 0.35 });
      burst({ type: 'bandpass', freq: 900, q: 3, gain: level * 0.8, attack: 0.05, decay: seconds, pan, send: 0.3 });
    },
    // A key on a settings screen.
    beep(position) {
      const { pan, gain } = place(position);
      tone({ type: 'square', freq: 1250, gain: 0.05 * gain, decay: 0.05, pan, send: 0.15 });
      tone({ type: 'square', freq: 1660, gain: 0.05 * gain, decay: 0.07, when: 0.07, pan, send: 0.15 });
    },
  };
}
