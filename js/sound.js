// ================= 効果音(Web Audio API・音声ファイル不要) =================
const Sound = (() => {
  const LS_MUTE = 'idk_muted';
  let ctx = null;
  let muted = localStorage.getItem(LS_MUTE) === '1';

  function ensure() {
    if (muted) return null;
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      try { ctx = new AC(); } catch { return null; }
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  // 1音鳴らす。delay秒後から dur秒かけて減衰
  function tone(freq, delay, dur, { type = 'sine', gain = 0.16, slideTo = null } = {}) {
    const c = ensure();
    if (!c) return;
    const t0 = c.currentTime + delay;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gain, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(c.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
  }

  // ノイズ状の打撃音(お手つきのバツ音の芯に使う)
  function thud(delay, dur = 0.18, gain = 0.14) {
    const c = ensure();
    if (!c) return;
    const t0 = c.currentTime + delay;
    const len = Math.floor(c.sampleRate * dur);
    const buf = c.createBuffer(1, len, c.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    }
    const src = c.createBufferSource();
    const g = c.createGain();
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(900, t0);
    src.buffer = buf;
    g.gain.setValueAtTime(gain, t0);
    src.connect(lp).connect(g).connect(c.destination);
    src.start(t0);
  }

  const api = {
    // 出題準備(まもなく流れます)
    ready() {
      tone(660, 0, 0.14, { type: 'triangle', gain: 0.1 });
    },
    // 回答受付開始
    go() {
      tone(880, 0, 0.1, { type: 'triangle', gain: 0.13 });
      tone(1320, 0.09, 0.16, { type: 'triangle', gain: 0.13 });
    },
    // 札をタップした瞬間のフィードバック
    tap() {
      tone(1040, 0, 0.06, { type: 'square', gain: 0.05 });
    },
    // 自分が取った
    win() {
      [0, 0.09, 0.18].forEach((d, i) => {
        tone([784, 988, 1319][i], d, 0.3, { type: 'triangle', gain: 0.16 });
      });
      tone(1568, 0.28, 0.5, { type: 'sine', gain: 0.12 });
    },
    // 他の人が取った(控えめ)
    taken() {
      tone(660, 0, 0.16, { type: 'triangle', gain: 0.09 });
      tone(880, 0.11, 0.22, { type: 'triangle', gain: 0.09 });
    },
    // お手つき
    miss() {
      thud(0);
      tone(180, 0, 0.34, { type: 'sawtooth', gain: 0.13, slideTo: 90 });
      tone(150, 0.14, 0.3, { type: 'sawtooth', gain: 0.1, slideTo: 80 });
    },
    // 誰も取れず流れ札
    pass() {
      tone(420, 0, 0.42, { type: 'sine', gain: 0.1, slideTo: 200 });
    },
    // 結果発表
    fanfare() {
      const notes = [523, 659, 784, 1047];
      notes.forEach((f, i) => tone(f, i * 0.13, 0.34, { type: 'triangle', gain: 0.15 }));
      tone(1319, 0.52, 0.9, { type: 'sine', gain: 0.13 });
      tone(1047, 0.52, 0.9, { type: 'triangle', gain: 0.1 });
    },

    get muted() { return muted; },
    toggleMute() {
      muted = !muted;
      localStorage.setItem(LS_MUTE, muted ? '1' : '0');
      if (!muted) api.tap();
      return muted;
    },
    unlock() { ensure(); },
  };

  // モバイルはユーザー操作がないとAudioContextが動かないので初回タップで解錠
  const unlockOnce = () => { api.unlock(); };
  document.addEventListener('pointerdown', unlockOnce, { once: true });
  document.addEventListener('keydown', unlockOnce, { once: true });

  return api;
})();

// ミュートボタンを右上に差し込む(両画面共通)
function mountMuteButton() {
  const btn = document.createElement('button');
  btn.className = 'mute-btn';
  btn.type = 'button';
  const paint = () => {
    btn.textContent = Sound.muted ? '🔇' : '🔊';
    btn.setAttribute('aria-label', Sound.muted ? '効果音オフ' : '効果音オン');
    btn.classList.toggle('is-muted', Sound.muted);
  };
  btn.addEventListener('click', () => { Sound.toggleMute(); paint(); });
  paint();
  document.body.appendChild(btn);
}
