// ================= YouTube音声再生(ホスト/プレイヤー共通) =================
// 映像はCSSで隠して音だけ使う。全端末で同じ瞬間に鳴らすため
// 「先読み(cue)して待つ → 予約時刻に一斉再生」の2段構えにしている。
const YTAudio = (() => {
  let player = null;
  let apiPromise = null;
  let unlocked = false;
  let cueWaiter = null;
  let playTimer = null;
  let stopTimer = null;
  let warmTimer = null;
  let armTimer = null;
  const listeners = { playing: [], error: [] };

  // 予約時刻の何ms前に「無音で温める」「頭出しして止める」を行うか。
  // 全端末を「頭出し済みで一時停止」という同じ状態に揃えられるかがズレを決めるので、
  // 温めには遅い端末でも間に合う長さを取る(短いと一部の端末だけ読み込み途中のまま
  // 再生開始してしまい、200ms以上ズレる)。
  const WARM_MS = 2500;
  const HOLD_MS = 600;

  function emit(name, arg) {
    for (const fn of (listeners[name] || []).slice()) fn(arg);
  }

  function init() {
    if (apiPromise) return apiPromise;
    apiPromise = new Promise(resolve => {
      const create = () => {
        player = new YT.Player('yt-player', {
          width: 320,
          height: 180,
          playerVars: { playsinline: 1, controls: 0, rel: 0, fs: 0, disablekb: 1, iv_load_policy: 3 },
          events: {
            onReady: () => resolve(),
            onStateChange: e => {
              if (e.data === YT.PlayerState.CUED && cueWaiter) {
                const w = cueWaiter;
                cueWaiter = null;
                w();
              }
              if (e.data === YT.PlayerState.PLAYING) emit('playing');
            },
            onError: e => emit('error', e),
          },
        });
      };
      if (window.YT && window.YT.Player) return create();
      window.onYouTubeIframeAPIReady = create;
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      document.head.appendChild(s);
    });
    return apiPromise;
  }

  function clearTimers() {
    clearTimeout(playTimer);
    clearTimeout(stopTimer);
    clearTimeout(warmTimer);
    clearTimeout(armTimer);
  }

  return {
    on(name, fn) { (listeners[name] = listeners[name] || []).push(fn); },
    get unlocked() { return unlocked; },
    get available() { return !!player; },

    // API読み込みとプレイヤー生成だけ先に済ませておく。
    // これをやらないと初回のcue/unlockがAPI取得待ちで数秒かかる。
    prepare() { return init(); },

    // 出題前の先読み。再生準備が整う(CUED)まで待つ。取りこぼしても止まらないようタイムアウト付き
    async cue(videoId, start, timeoutMs = 8000) {
      await init();
      clearTimers();
      try { player.pauseVideo(); } catch {}
      return new Promise(resolve => {
        let done = false;
        const finish = ok => { if (!done) { done = true; resolve(ok); } };
        cueWaiter = () => finish(true);
        setTimeout(() => finish(false), timeoutMs);
        try {
          player.cueVideoById({ videoId, startSeconds: start });
        } catch {
          finish(false);
        }
      });
    },

    // localMs(この端末のDate.now()基準)に再生予約し、duration秒で止める。
    //
    // 単に予約時刻にplayVideo()するだけだと、YouTube側の再生開始バッファが
    // 端末ごとに数百ms〜1秒違うため音がバラバラに鳴ってしまう。そこで
    //   ①先に無音で走らせてバッファを温める → ②頭出しして一時停止 → ③予約時刻に再開
    // という3段階にして、予約時刻には「バッファ済みの一時停止からの再開」だけが
    // 残るようにしている。これで端末間のズレがほぼ無くなる。
    schedule(localMs, start, duration) {
      if (!player) return;
      clearTimers();
      const at = ms => Math.max(0, ms - Date.now());

      // ② 頭出しして一時停止する。時間で決め打ちにすると端末によって
      //    「温めが終わっている/まだ途中」の差がそのまま音のズレになるので、
      //    実際に再生状態になったのを検知してから止める(間に合わなければ保険で強制)。
      let held = false;
      const onWarmPlaying = () => hold();
      const hold = () => {
        if (held) return;
        held = true;
        const i = listeners.playing.indexOf(onWarmPlaying);
        if (i >= 0) listeners.playing.splice(i, 1);
        try {
          player.pauseVideo();
          player.seekTo(start, true);
          player.setVolume(100);
        } catch {}
      };

      // ① 無音で先行再生してバッファを温める
      warmTimer = setTimeout(() => {
        listeners.playing.push(onWarmPlaying);
        try {
          player.seekTo(start, true);
          player.setVolume(0);
          player.unMute();
          player.playVideo();
        } catch {}
      }, at(localMs - WARM_MS));

      armTimer = setTimeout(hold, at(localMs - HOLD_MS)); // 保険

      // ③ 予約時刻ちょうどに再開
      playTimer = setTimeout(() => {
        try { player.playVideo(); } catch {}
      }, at(localMs));

      stopTimer = setTimeout(() => {
        try { player.pauseVideo(); } catch {}
      }, at(localMs) + duration * 1000);
    },

    // すぐ再生(エディタの試聴用)
    async playNow(videoId, start, duration) {
      await init();
      clearTimers();
      try {
        player.loadVideoById({ videoId, startSeconds: start });
        player.unMute();
        player.setVolume(100);
      } catch {}
      stopTimer = setTimeout(() => {
        try { player.pauseVideo(); } catch {}
      }, (duration + 1.5) * 1000);
    },

    stop() {
      clearTimers();
      try { player && player.pauseVideo(); } catch {}
    },

    // スマホの自動再生制限を解除する。必ずタップ等のユーザー操作の中から呼ぶこと。
    // 音量0で一瞬再生してすぐ止めるので、利用者には何も聞こえない。
    async unlock(videoId) {
      await init();
      return new Promise(resolve => {
        let settled = false;
        const onPlaying = () => finish(true);
        const finish = ok => {
          if (settled) return;
          settled = true;
          const i = listeners.playing.indexOf(onPlaying);
          if (i >= 0) listeners.playing.splice(i, 1);
          try { player.pauseVideo(); player.setVolume(100); } catch {}
          unlocked = ok;
          resolve(ok);
        };
        listeners.playing.push(onPlaying);
        setTimeout(() => finish(false), 8000);
        try {
          player.loadVideoById({ videoId, startSeconds: 0 });
          player.setVolume(0);
          player.playVideo();
        } catch {
          finish(false);
        }
      });
    },
  };
})();
