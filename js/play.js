// ================= プレイヤー画面 =================
const LS_NAME = 'idk_player_name';

const socket = io();

const state = {
  joined: false,
  code: '',
  name: '',
  you: null,          // { id, name }
  cards: [],
  players: [],
  phase: 'lobby',
  lockedMe: false,
  qNumber: 0,
  totalQ: 0,
  warmupVideoId: null, // 自動再生の解除に使う(セット内の曲=札を見れば分かる情報)
};

let pendingClip = null; // 先読み中のクリップ { videoId, start, duration }

// ---------- 画面切替 ----------
function showScreen(name) {
  for (const id of ['join', 'game', 'over']) {
    $('#scr-' + id).classList.toggle('hidden', id !== name);
  }
}

// ---------- 描画 ----------
function renderTop() {
  $('#pt-room').textContent = 'ルーム ' + state.code;
  $('#pt-progress').textContent = state.totalQ
    ? `第${Math.max(1, state.qNumber)}問 / ${state.totalQ}`
    : '';
  const me = state.players.find(p => p.id === state.you?.id);
  $('#pt-score').textContent = me ? `${me.score}枚 🎴` : '';
}

function renderStrip() {
  const wrap = $('#players-strip');
  wrap.innerHTML = '';
  for (const p of [...state.players].sort((a, b) => b.score - a.score)) {
    const chip = document.createElement('span');
    chip.className = 'chip score-chip'
      + (p.connected ? '' : ' offline')
      + (p.id === state.you?.id ? ' me' : '');
    chip.innerHTML = `${esc(p.name)} <b>${p.score}</b>`;
    wrap.appendChild(chip);
  }
}

function renderGame() {
  renderTop();
  renderStrip();
  renderCards($('#play-cards'), state.cards, {
    onTap: grabCard,
    disabled: !(state.phase === 'answering' && !state.lockedMe),
  });
  updateBanner();
}

function updateBanner() {
  const el = $('#status-banner');
  el.className = 'status-banner';
  if (state.phase === 'lobby') {
    el.textContent = '✅ 参加OK! ホストの開始待ち…';
  } else if (state.phase === 'armed') {
    el.textContent = '🎧 まもなく流れます…';
    el.classList.add('armed');
  } else if (state.phase === 'answering') {
    if (state.lockedMe) {
      el.textContent = '🙅 お手つき! この問題はお休み';
      el.classList.add('locked');
    } else {
      el.textContent = '🎵 どの曲!? 札をタップ!';
      el.classList.add('live');
    }
  } else if (state.phase === 'revealed') {
    el.textContent = '次の問題を待っています…';
  } else {
    el.textContent = '次の問題を待っています…';
  }
}

function applySnapshot(snap, you) {
  state.cards = snap.cards;
  state.players = snap.players;
  state.phase = snap.phase === 'lobby' ? 'lobby' : (snap.phase === 'armed' ? 'armed' : (snap.phase === 'answering' ? 'answering' : 'idle'));
  state.qNumber = snap.qNumber;
  state.totalQ = snap.totalQ;
  if (snap.warmupVideoId) state.warmupVideoId = snap.warmupVideoId;
  // 再接続時は出題中のお手つき状態をサーバーから引き継ぐ
  state.lockedMe = !!(you && you.locked);
  if (snap.phase === 'over') {
    showScreen('over');
  } else {
    showScreen('game');
    renderGame();
    updateAudioUnlockUI();
    YTAudio.prepare(); // 出題前にAPIとプレイヤーを用意しておく
  }
}

// ---------- 音の準備(スマホの自動再生制限を解除) ----------
const UNLOCK_HTML = $('#btn-audio-unlock').innerHTML;

function updateAudioUnlockUI() {
  $('#btn-audio-unlock').classList.toggle(
    'hidden', YTAudio.unlocked || !state.warmupVideoId
  );
}

async function unlockAudio() {
  const btn = $('#btn-audio-unlock');
  if (!state.warmupVideoId) return;
  btn.disabled = true;
  btn.textContent = '準備中…';
  const ok = await YTAudio.unlock(state.warmupVideoId);
  btn.disabled = false;
  btn.innerHTML = UNLOCK_HTML;
  if (ok) {
    btn.classList.add('hidden');
    toast('🔊 音の準備ができました!');
  } else {
    toast('音を出せませんでした。もう一度タップするか、ホストの音を聞いてください', 4000);
  }
}

// ---------- 操作 ----------
function grabCard(cardId) {
  if (state.phase !== 'answering' || state.lockedMe) return;
  socket.emit('player:grab', { cardId });
  Sound.tap();
  if (navigator.vibrate) navigator.vibrate(30);
}

function join() {
  const code = $('#join-code').value.trim();
  const name = $('#join-name').value.trim();
  $('#join-error').textContent = '';
  if (!/^\d{4}$/.test(code)) {
    $('#join-error').textContent = 'ルームコードは4桁の数字です';
    return;
  }
  if (!name) {
    $('#join-error').textContent = 'なまえを入力してください';
    return;
  }
  localStorage.setItem(LS_NAME, name);
  socket.emit('player:join', { code, name }, res => {
    if (res.error) {
      $('#join-error').textContent = res.error;
      return;
    }
    state.joined = true;
    state.code = code;
    state.name = name;
    state.you = res.you;
    applySnapshot(res.state, res.you);
  });
}

// ---------- Socket イベント ----------
socket.on('players:update', players => {
  if (!state.joined) return;
  state.players = players;
  renderTop();
  renderStrip();
});

socket.on('game:started', snap => {
  if (!state.joined) return;
  window.kazoe?.('play'); // 遊ばれた回数
  $('#ol-result').classList.add('hidden');
  $('#ol-lock').classList.add('hidden');
  applySnapshot(snap);
  toast('ゲームスタート!');
});

// ---- 一斉再生: 先読み → 予約時刻に再生 ----
socket.on('question:preload', async data => {
  pendingClip = data;
  await YTAudio.cue(data.videoId, data.start);
  socket.emit('client:cued');
});

socket.on('question:playat', ({ playAt }) => {
  if (!pendingClip) return;
  YTAudio.schedule(toLocalTime(playAt), pendingClip.start, pendingClip.duration);
});

socket.on('question:armed', ({ qNumber, totalQ }) => {
  state.phase = 'armed';
  state.qNumber = qNumber;
  state.totalQ = totalQ;
  state.lockedMe = false;
  $('#ol-result').classList.add('hidden');
  $('#ol-lock').classList.add('hidden');
  renderGame();
  Sound.ready();
});

socket.on('question:live', () => {
  state.phase = 'answering';
  state.lockedMe = false;
  renderGame();
  Sound.go();
  if (navigator.vibrate) navigator.vibrate([60, 40, 60]);
});

socket.on('question:replay', () => toast('🔁 もう一回流れるよ!'));

socket.on('question:otetsuki', ({ playerId, cardId }) => {
  const btn = $('#play-cards').querySelector(`[data-id="${cardId}"]`);
  if (btn) {
    btn.classList.add('shake');
    setTimeout(() => btn.classList.remove('shake'), 600);
  }
  if (playerId === state.you?.id) {
    state.lockedMe = true;
    $('#ol-lock').classList.remove('hidden');
    setTimeout(() => $('#ol-lock').classList.add('hidden'), 1500);
    renderGame();
    Sound.miss();
    if (navigator.vibrate) navigator.vibrate(200);
  }
});

socket.on('question:result', data => {
  YTAudio.stop();
  pendingClip = null;
  state.phase = 'revealed';
  state.players = data.players;
  state.qNumber = data.qNumber;
  state.totalQ = data.totalQ;
  const card = state.cards.find(c => c.id === data.cardId);
  if (card) {
    card.taken = true;
    card.takenBy = data.winner ? data.winner.name : null;
  }
  $('#ol-lock').classList.add('hidden');
  renderGame();

  // 結果オーバーレイ
  const isMe = data.winner && data.winner.id === state.you?.id;
  if (isMe) Sound.win(); else if (data.winner) Sound.taken(); else Sound.pass();
  $('#ol-result-head').textContent = data.winner
    ? (isMe ? `🎉 とった! (${(data.elapsedMs / 1000).toFixed(2)}秒)` : `🏆 ${data.winner.name} が獲得! (${(data.elapsedMs / 1000).toFixed(2)}秒)`)
    : '💨 誰も取れず…';
  const thumb = $('#ol-result-thumb');
  if (data.song.thumbnail) {
    thumb.src = data.song.thumbnail;
    thumb.classList.remove('hidden');
  } else {
    thumb.classList.add('hidden');
  }
  $('#ol-result-title').textContent = data.song.label + '(' + data.song.title + ')';
  $('#ol-result').classList.remove('hidden');
});

socket.on('game:over', ({ ranking }) => {
  YTAudio.stop();
  pendingClip = null;
  $('#ol-result').classList.add('hidden');
  $('#ol-lock').classList.add('hidden');
  renderRanking($('#over-ranking'), ranking);
  showScreen('over');
  Sound.fanfare();
});

socket.on('host:offline', () => toast('⚠ ホストの接続が切れました。復帰を待っています…', 4000));
socket.on('host:online', () => toast('ホストが復帰しました'));

socket.on('room:closed', ({ reason } = {}) => {
  state.joined = false;
  toast(reason || 'ルームが閉じられました', 4000);
  showScreen('join');
});

socket.on('connect', () => {
  syncClock(socket);
  // 再接続時は同じ名前で入り直す(サーバー側で引き継ぎされる)
  if (state.joined) {
    socket.emit('player:join', { code: state.code, name: state.name }, res => {
      if (res.error) {
        state.joined = false;
        showScreen('join');
        $('#join-error').textContent = res.error;
      } else {
        state.you = res.you;
        applySnapshot(res.state, res.you);
        toast('再接続しました');
      }
    });
  }
});

socket.on('disconnect', () => {
  if (state.joined) toast('⚠ 接続が切れました。再接続中…', 4000);
});

// ---------- イベント登録 ----------
$('#btn-join').addEventListener('click', join);
$('#btn-audio-unlock').addEventListener('click', unlockAudio);
$('#join-name').addEventListener('keydown', e => { if (e.key === 'Enter') join(); });
$('#ol-result').addEventListener('click', () => $('#ol-result').classList.add('hidden'));
$('#btn-leave').addEventListener('click', () => location.href = 'play.html');

// ---------- 起動 ----------
mountMuteButton();
const params = new URLSearchParams(location.search);
if (params.get('room')) $('#join-code').value = params.get('room');
$('#join-name').value = localStorage.getItem(LS_NAME) || '';
showScreen('join');
