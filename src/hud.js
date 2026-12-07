// DOM heads-up display: crosshair, hit marker, ammo, hit counter, frame rate and the two settings.

import * as THREE from 'three';

const DAMAGE_NUMBERS = 10;

export function createHud(root, { qualities, quality, sensitivity, onQuality, onSensitivity }) {
  root.innerHTML = `
    <div class="crosshair" data-crosshair></div>
    <div class="hitmarker" data-hitmarker></div>
    <div class="killmarker" data-killmarker><i></i><i></i><i></i><i></i><b></b><span data-killlabel></span></div>
    <div class="hud-ammo"><span data-ammo>0</span><small data-magazine></small></div>
    <div class="hud-hits">Hits<b data-hits>0</b></div>
    <div class="hud-range">Down<b data-downs>0</b>Headshots<b data-headshots>0</b></div>
    <div class="hud-damage" data-damage></div>
    <div class="hud-prompt" data-prompt></div>
    <div class="hud-panel">
      <label>Quality
        <select data-quality>${qualities.map((preset) => `<option value="${preset.value}"${preset.value === quality ? ' selected' : ''}>${preset.label}</option>`).join('')}</select>
      </label>
      <label>Sensitivity
        <input type="range" min="0.3" max="3" step="0.05" value="${sensitivity}" data-sensitivity>
      </label>
    </div>
    <div class="hud-fps" data-fps></div>`;

  const find = (name) => root.querySelector(`[data-${name}]`);
  const crosshair = find('crosshair');
  const hitmarker = find('hitmarker');
  const killmarker = find('killmarker');
  const killLabel = find('killlabel');
  const ammo = find('ammo');
  const magazine = find('magazine');
  const hits = find('hits');
  const downs = find('downs');
  const headshots = find('headshots');
  const prompt = find('prompt');
  const fps = find('fps');
  const qualitySelect = find('quality');
  const sensitivityInput = find('sensitivity');

  // Damage numbers float up from where the bullet landed: a small pool, reused round-robin.
  const damageLayer = find('damage');
  const damagePool = Array.from({ length: DAMAGE_NUMBERS }, () => damageLayer.appendChild(document.createElement('span')));
  const projected = new THREE.Vector3();
  let damageCursor = 0;

  qualitySelect.addEventListener('change', () => onQuality(qualitySelect.value));
  sensitivityInput.addEventListener('input', () => onSensitivity(Number(sensitivityInput.value)));

  return {
    setAmmo(count, size) {
      ammo.textContent = String(count);
      magazine.textContent = `/ ${size}`;
    },
    setHits(count) {
      hits.textContent = String(count);
    },
    setRange({ downs: downCount, headshots: headshotCount }) {
      downs.textContent = String(downCount);
      headshots.textContent = String(headshotCount);
    },
    damage(camera, point, amount, critical = false) {
      projected.copy(point).project(camera);
      if (projected.z < -1 || projected.z > 1) return;
      const element = damagePool[damageCursor];
      damageCursor = (damageCursor + 1) % damagePool.length;
      element.textContent = String(amount);
      element.style.left = `${(projected.x * 0.5 + 0.5) * window.innerWidth}px`;
      element.style.top = `${(-projected.y * 0.5 + 0.5) * window.innerHeight}px`;
      element.classList.toggle('critical', critical);
      element.classList.remove('on');
      void element.offsetWidth; // restart the animation
      element.classList.add('on');
    },
    hitmarker() {
      hitmarker.classList.remove('on');
      void hitmarker.offsetWidth; // restart the animation
      hitmarker.classList.add('on');
    },
    // The shot that finishes a target: four heavy ticks punched outwards, a shock ring, a flash of colour in
    // the crosshair itself and a word under it.
    kill(critical = false) {
      killLabel.textContent = critical ? 'HEADSHOT' : 'DOWN';
      killmarker.classList.toggle('critical', critical);
      crosshair.classList.toggle('critical', critical);
      for (const element of [killmarker, crosshair]) {
        element.classList.remove('on', 'kick');
        void element.offsetWidth; // restart the animation
      }
      killmarker.classList.add('on');
      crosshair.classList.add('kick');
    },
    setFps(text) {
      fps.textContent = text;
    },
    // One line under the crosshair: what a key does right now.
    setPrompt(text) {
      if (prompt.textContent === text) return;
      prompt.textContent = text;
      prompt.classList.toggle('on', text !== '');
    },
    setAim(amount) {
      crosshair.style.opacity = String(0.85 * (1 - amount));
    },
    setQuality(name) {
      qualitySelect.value = name;
    },
  };
}
