// DOM heads-up display: crosshair, hit marker, ammo, hit counter, frame rate and the two settings.

export function createHud(root, { qualities, quality, sensitivity, onQuality, onSensitivity }) {
  root.innerHTML = `
    <div class="crosshair" data-crosshair></div>
    <div class="hitmarker" data-hitmarker></div>
    <div class="hud-ammo"><span data-ammo>0</span><small data-magazine></small></div>
    <div class="hud-hits">Hits<b data-hits>0</b></div>
    <div class="hud-panel">
      <label>Quality
        <select data-quality>${qualities.map((name) => `<option value="${name}"${name === quality ? ' selected' : ''}>${name}</option>`).join('')}</select>
      </label>
      <label>Sensitivity
        <input type="range" min="0.3" max="3" step="0.05" value="${sensitivity}" data-sensitivity>
      </label>
    </div>
    <div class="hud-fps" data-fps></div>`;

  const find = (name) => root.querySelector(`[data-${name}]`);
  const crosshair = find('crosshair');
  const hitmarker = find('hitmarker');
  const ammo = find('ammo');
  const magazine = find('magazine');
  const hits = find('hits');
  const fps = find('fps');
  const qualitySelect = find('quality');
  const sensitivityInput = find('sensitivity');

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
    hitmarker() {
      hitmarker.classList.remove('on');
      void hitmarker.offsetWidth; // restart the animation
      hitmarker.classList.add('on');
    },
    setFps(text) {
      fps.textContent = text;
    },
    setAim(amount) {
      crosshair.style.opacity = String(0.85 * (1 - amount));
    },
    setQuality(name) {
      qualitySelect.value = name;
    },
  };
}
