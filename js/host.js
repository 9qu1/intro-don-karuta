// ================= ホスト画面 =================
const LS_SETS = 'idk_sets_v1';
const LS_PUBLISHED = 'idk_published_v1'; // ローカルのセットid -> { remoteId, editToken }
const LS_AUTHOR = 'idk_author';
const LS_ADMIN = 'idk_admin_key';

let sets = loadSets();
let editing = null;      // 編集中のセット(コピー)
let editingIsNew = false;
let room = null;         // { code, songCount }
let current = null;      // 出題中の曲 { videoId, start, duration, label, title }
let lastSnapshot = null;
let questionCount = 0;   // 0 = 登録曲すべて

const socket = io();

// ---------- セットの読み書き ----------
function loadSets() {
  try {
    const v = JSON.parse(localStorage.getItem(LS_SETS));
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}
function saveSets() {
  localStorage.setItem(LS_SETS, JSON.stringify(sets));
}

// ---------- 公開状態の記録 ----------
// 公開時に受け取ったトークンが、更新・取り消しの権限になる
function loadPublished() {
  try {
    const v = JSON.parse(localStorage.getItem(LS_PUBLISHED));
    return v && typeof v === 'object' ? v : {};
  } catch { return {}; }
}
function savePublished(v) {
  localStorage.setItem(LS_PUBLISHED, JSON.stringify(v));
}
let published = loadPublished();

// ローカル起動かどうか(本番では参加URLに公開オリジンを使う)
function isLocalHost() {
  return ['localhost', '127.0.0.1', '::1', '0.0.0.0'].includes(location.hostname);
}

// ---------- ビュー切替 ----------
function showView(name) {
  for (const id of ['home', 'editor', 'room', 'public']) {
    $('#view-' + id).classList.toggle('hidden', id !== name);
  }
}
function showRoomSection(name) {
  for (const id of ['lobby', 'game', 'over']) {
    $('#room-' + id).classList.toggle('hidden', id !== name);
  }
}

// ---------- YouTube URL解析 ----------
function parseYouTube(url) {
  url = String(url || '').trim();
  let videoId = null, start = 0;
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\.|^m\./, '');
    if (host === 'youtu.be') {
      videoId = u.pathname.slice(1).split('/')[0];
    } else if (host === 'youtube.com' || host === 'music.youtube.com') {
      if (u.pathname === '/watch') videoId = u.searchParams.get('v');
      const m = u.pathname.match(/^\/(shorts|embed|live)\/([\w-]{6,})/);
      if (m) videoId = m[2];
    }
    const t = u.searchParams.get('t');
    if (t) {
      const tm = String(t).match(/^(?:(\d+)h)?(?:(\d+)m)?(\d+)s?$/);
      if (tm) start = (+tm[1] || 0) * 3600 + (+tm[2] || 0) * 60 + (+tm[3] || 0);
    }
  } catch {
    if (/^[\w-]{11}$/.test(url)) videoId = url;
  }
  if (videoId && !/^[\w-]{11}$/.test(videoId)) videoId = null;
  return videoId ? { videoId, start } : null;
}

// ---------- YouTube 再生 ----------
// 実際の再生は共通モジュール(YTAudio)が担当し、
// 「先読み → サーバーが配る予約時刻に一斉再生」で全端末の音を揃える。
let inEditorPreview = false;

YTAudio.on('error', () => {
  if (inEditorPreview) {
    toast('⚠ この動画は埋め込み再生できません(権利者の設定)。別の動画に差し替えてください。', 4000);
  } else {
    setStatus('⚠ この動画は埋め込み再生できませんでした。「誰も取れない(答えを出す)」でスキップしてください。', 'warn');
    $('#btn-giveup').disabled = false;
  }
});

function stopClip() {
  YTAudio.stop();
}

// ---------- ホーム ----------
function renderHome() {
  const list = $('#sets-list');
  list.innerHTML = '';
  if (sets.length === 0) {
    list.innerHTML = '<p class="hint">まだセットがありません。「新しいセットを作る」から始めましょう!</p>';
  }
  for (const set of sets) {
    const pub = published[set.id];
    const row = document.createElement('div');
    row.className = 'set-row';
    row.innerHTML = `
      <div class="set-info">
        <div class="set-name">${esc(set.name)}${pub ? '<span class="pub-badge">公開中</span>' : ''}</div>
        <div class="set-meta">${set.songs.length}曲</div>
      </div>
      <div class="set-actions">
        <button class="btn primary" data-act="play">▶ このセットで遊ぶ</button>
        <button class="btn ghost" data-act="edit">編集</button>
        ${pub
          ? '<button class="btn ghost" data-act="repub">公開を更新</button><button class="btn ghost" data-act="unpub">公開をやめる</button>'
          : '<button class="btn secondary" data-act="pub">🌐 公開する</button>'}
        <button class="btn ghost" data-act="del">削除</button>
      </div>`;
    row.querySelector('[data-act=play]').addEventListener('click', () => createRoom(set));
    row.querySelector('[data-act=edit]').addEventListener('click', () => openEditor(set));
    if (pub) {
      row.querySelector('[data-act=repub]').addEventListener('click', () => updatePublished(set));
      row.querySelector('[data-act=unpub]').addEventListener('click', () => unpublishSet(set));
    } else {
      row.querySelector('[data-act=pub]').addEventListener('click', () => openPublishDialog(set));
    }
    row.querySelector('[data-act=del]').addEventListener('click', () => {
      if (!confirm(`「${set.name}」を削除しますか?`)) return;
      if (published[set.id] && !confirm('このセットは公開中です。削除しても公開は残ります。続けますか?')) return;
      sets = sets.filter(s => s.id !== set.id);
      saveSets();
      renderHome();
    });
    list.appendChild(row);
  }
}

// ---------- 公開する ----------
let publishTarget = null;

function openPublishDialog(set) {
  publishTarget = set;
  $('#pub-name').value = set.name;
  $('#pub-author').value = localStorage.getItem(LS_AUTHOR) || '';
  $('#pub-error').textContent = '';
  $('#ol-publish').classList.remove('hidden');
}

function closePublishDialog() {
  publishTarget = null;
  $('#ol-publish').classList.add('hidden');
}

function setPayload(set, name, author) {
  return {
    name,
    author,
    songs: set.songs
      .filter(s => s.videoId && String(s.label || '').trim())
      .map(s => ({
        videoId: s.videoId, label: s.label, title: s.title,
        thumbnail: s.thumbnail, start: s.start, duration: s.duration,
      })),
  };
}

async function doPublish() {
  if (!publishTarget) return;
  const set = publishTarget;
  const name = $('#pub-name').value.trim();
  const author = $('#pub-author').value.trim();
  if (!name) { $('#pub-error').textContent = 'セット名を入力してください'; return; }

  const btn = $('#btn-publish-go');
  btn.disabled = true;
  btn.textContent = '公開中…';
  try {
    const res = await fetch(io.apiBase() + '/api/sets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(setPayload(set, name, author)),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '公開できませんでした');
    published[set.id] = { remoteId: data.id, editToken: data.editToken };
    savePublished(published);
    localStorage.setItem(LS_AUTHOR, author);
    closePublishDialog();
    renderHome();
    toast('🌐 公開しました!「みんなの公開セット」から誰でも追加できます', 4000);
  } catch (e) {
    $('#pub-error').textContent = e.message;
  } finally {
    btn.disabled = false;
    btn.textContent = '公開する';
  }
}

async function updatePublished(set) {
  const pub = published[set.id];
  if (!pub) return;
  try {
    const res = await fetch(io.apiBase() + '/api/sets/' + encodeURIComponent(pub.remoteId), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-edit-token': pub.editToken },
      body: JSON.stringify(setPayload(set, set.name, localStorage.getItem(LS_AUTHOR) || '')),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '更新できませんでした');
    toast('公開中の内容を今のセットで更新しました');
  } catch (e) {
    toast('⚠ ' + e.message, 4000);
  }
}

async function unpublishSet(set) {
  const pub = published[set.id];
  if (!pub) return;
  if (!confirm(`「${set.name}」の公開をやめますか?`)) return;
  try {
    const res = await fetch(io.apiBase() + '/api/sets/' + encodeURIComponent(pub.remoteId), {
      method: 'DELETE',
      headers: { 'x-edit-token': pub.editToken },
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '取り消せませんでした');
    delete published[set.id];
    savePublished(published);
    renderHome();
    toast('公開をやめました');
  } catch (e) {
    toast('⚠ ' + e.message, 4000);
  }
}

// ---------- 管理者モード(運営者だけが誰の公開でも取り消せる) ----------
let adminKey = localStorage.getItem(LS_ADMIN) || '';

// HTTPヘッダーはISO-8859-1しか運べず、日本語の管理キーだとfetchが例外になる。
// base64にして送り、サーバー側で戻す。
function adminHeader() {
  const bytes = new TextEncoder().encode(adminKey);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return { 'x-admin-key': btoa(bin) };
}

function renderAdminBox() {
  $('#admin-off').classList.toggle('hidden', !!adminKey);
  $('#admin-on').classList.toggle('hidden', !adminKey);
  $('#admin-form').classList.add('hidden');
}

async function adminLogin() {
  const key = $('#admin-key').value;
  const err = $('#admin-error');
  err.textContent = '';
  if (!key) { err.textContent = '管理キーを入力してください'; return; }
  const btn = $('#btn-admin-login');
  btn.disabled = true;
  const previous = adminKey;
  adminKey = key;
  try {
    const res = await fetch(io.apiBase() + '/api/admin/verify', { method: 'POST', headers: adminHeader() });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '確認できませんでした');
    localStorage.setItem(LS_ADMIN, key);
    $('#admin-key').value = '';
    renderAdminBox();
    renderPublicList();
    toast('🔑 管理者モードになりました');
  } catch (e) {
    adminKey = previous;
    err.textContent = e.message;
  } finally {
    btn.disabled = false;
  }
}

function adminLogout() {
  adminKey = '';
  localStorage.removeItem(LS_ADMIN);
  renderAdminBox();
  renderPublicList();
  toast('管理者モードを解除しました');
}

async function adminDelete(row, btn) {
  if (!confirm(`公開セット「${row.name}」を削除しますか?\n公開した本人のリストからは消えません。`)) return;
  btn.disabled = true;
  btn.textContent = '削除中…';
  try {
    const res = await fetch(io.apiBase() + '/api/sets/' + encodeURIComponent(row.id), {
      method: 'DELETE',
      headers: adminHeader(),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '削除できませんでした');
    // 自分が公開したものだった場合は手元の記録も消す
    for (const [localId, p] of Object.entries(published)) {
      if (p.remoteId === row.id) delete published[localId];
    }
    savePublished(published);
    renderHome();
    renderPublicList();
    toast(`「${row.name}」を削除しました`);
  } catch (e) {
    btn.disabled = false;
    btn.textContent = '🗑 削除';
    toast('⚠ ' + e.message, 4000);
  }
}

// ---------- みんなの公開セット ----------
async function renderPublicList() {
  const wrap = $('#public-list');
  wrap.innerHTML = '<p class="hint">読み込み中…</p>';
  try {
    const res = await fetch(io.apiBase() + '/api/sets');
    const rows = await res.json();
    if (!res.ok) throw new Error(rows.error || '取得できませんでした');
    wrap.innerHTML = '';
    if (!rows.length) {
      wrap.innerHTML = '<p class="hint">まだ公開されているセットはありません。あなたが最初の1つを公開してみませんか?</p>';
      return;
    }
    const mine = new Set(Object.values(published).map(p => p.remoteId));
    for (const r of rows) {
      const when = r.createdAt ? new Date(r.createdAt).toLocaleDateString('ja-JP') : '';
      const row = document.createElement('div');
      row.className = 'set-row';
      row.innerHTML = `
        <div class="set-info">
          <div class="set-name">${esc(r.name)}${mine.has(r.id) ? '<span class="pub-badge">あなたの公開</span>' : ''}</div>
          <div class="set-meta">${r.songCount}曲${r.author ? ' ・ ' + esc(r.author) : ''}${when ? ' ・ ' + when : ''}</div>
        </div>
        <div class="set-actions">
          <button class="btn primary" data-act="add">自分のリストに追加</button>
          ${adminKey ? '<button class="btn warn" data-act="admin-del">🗑 削除</button>' : ''}
        </div>`;
      row.querySelector('[data-act=add]').addEventListener('click', e => addPublicSet(r, e.currentTarget));
      const delBtn = row.querySelector('[data-act=admin-del]');
      if (delBtn) delBtn.addEventListener('click', e => adminDelete(r, e.currentTarget));
      wrap.appendChild(row);
    }
  } catch (e) {
    wrap.innerHTML = `<p class="hint">⚠ ${esc(e.message)}</p>`;
  }
}

async function addPublicSet(row, btn) {
  btn.disabled = true;
  btn.textContent = '追加中…';
  try {
    const res = await fetch(io.apiBase() + '/api/sets/' + encodeURIComponent(row.id));
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '取得できませんでした');
    sets.push({
      id: 's' + Date.now(),
      name: data.name,
      songs: (data.songs || []).map(s => ({ ...s, url: 'https://www.youtube.com/watch?v=' + s.videoId })),
    });
    saveSets();
    renderHome();
    btn.textContent = '✅ 追加しました';
    toast(`「${data.name}」を追加しました`);
  } catch (e) {
    btn.disabled = false;
    btn.textContent = '自分のリストに追加';
    toast('⚠ ' + e.message, 4000);
  }
}

// ---------- エディタ ----------
function openEditor(set) {
  editingIsNew = !set;
  editing = set
    ? JSON.parse(JSON.stringify(set))
    : { id: 's' + Date.now(), name: '', songs: [] };
  $('#ed-name').value = editing.name;
  $('#ed-url').value = '';
  renderEditorSongs();
  showView('editor');
}

function renderEditorSongs() {
  const wrap = $('#ed-songs');
  wrap.innerHTML = '';
  if (editing.songs.length === 0) {
    wrap.innerHTML = '<p class="hint">上の欄にYouTubeのURLを貼って「追加」を押してください。</p>';
  }
  editing.songs.forEach((song, i) => {
    const row = document.createElement('div');
    row.className = 'song-row';
    row.innerHTML = `
      <div class="song-no">${i + 1}</div>
      ${song.thumbnail ? `<img class="song-thumb" src="${esc(song.thumbnail)}" alt="">` : '<div class="song-thumb ph">🎵</div>'}
      <div class="song-fields">
        <input type="text" class="in-label" maxlength="40" placeholder="札の表示名(プレイヤーに見える答え)" value="${esc(song.label)}">
        <div class="song-title" title="${esc(song.title)}">元動画: ${esc(song.title)}</div>
        <div class="song-nums">
          <label>開始 <input type="number" class="in-start" min="0" step="0.5" value="${song.start}">秒から</label>
          <label>再生 <input type="number" class="in-dur" min="0.5" max="30" step="0.5" value="${song.duration}">秒</label>
          <button class="btn secondary small btn-preview">▶ 試聴</button>
          <button class="btn ghost small btn-del">削除</button>
        </div>
      </div>`;
    row.querySelector('.in-label').addEventListener('input', e => { song.label = e.target.value; });
    row.querySelector('.in-start').addEventListener('change', e => { song.start = Math.max(0, +e.target.value || 0); });
    row.querySelector('.in-dur').addEventListener('change', e => { song.duration = Math.min(30, Math.max(0.5, +e.target.value || DEFAULT_DURATION)); });
    row.querySelector('.btn-preview').addEventListener('click', () => {
      inEditorPreview = true;
      $('#yt-wrap').classList.remove('hidden');
      YTAudio.playNow(song.videoId, song.start, song.duration);
    });
    row.querySelector('.btn-del').addEventListener('click', () => {
      editing.songs.splice(i, 1);
      renderEditorSongs();
    });
    wrap.appendChild(row);
  });
}

async function addSongFromUrl() {
  const url = $('#ed-url').value.trim();
  if (!url) return;
  const parsed = parseYouTube(url);
  if (!parsed) {
    toast('YouTubeのURLとして認識できませんでした');
    return;
  }
  if (editing.songs.some(s => s.videoId === parsed.videoId)) {
    toast('この動画はすでに追加されています');
    return;
  }
  const btn = $('#btn-add-url');
  btn.disabled = true;
  btn.textContent = '取得中…';
  let title = '', thumbnail = null;
  try {
    const r = await fetch(io.apiBase() + '/api/oembed?url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + parsed.videoId));
    if (r.ok) {
      const d = await r.json();
      title = d.title || '';
      thumbnail = d.thumbnail || null;
    }
  } catch {}
  btn.disabled = false;
  btn.textContent = '追加';
  editing.songs.push({
    videoId: parsed.videoId,
    url,
    title: title || '(タイトル取得失敗)',
    label: title || '',
    thumbnail,
    start: parsed.start,
    duration: DEFAULT_DURATION,
  });
  $('#ed-url').value = '';
  renderEditorSongs();
  if (!title) toast('タイトルを取得できませんでした。札の表示名を手入力してください。', 3500);
}

function saveEditor() {
  editing.name = $('#ed-name').value.trim() || '無題のセット';
  editing.songs = editing.songs.filter(s => s.label.trim());
  const idx = sets.findIndex(s => s.id === editing.id);
  if (idx >= 0) sets[idx] = editing; else sets.push(editing);
  saveSets();
  editing = null;
  renderHome();
  showView('home');
}

// ---------- 書き出し / 読み込み ----------
function exportSets() {
  const blob = new Blob([JSON.stringify(sets, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'intro-don-karuta-sets.json';
  a.click();
  URL.revokeObjectURL(a.href);
}

function importSets(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(reader.result);
      if (!Array.isArray(data)) throw new Error();
      let n = 0;
      for (const s of data) {
        if (!s || !Array.isArray(s.songs)) continue;
        sets.push({ ...s, id: 's' + Date.now() + '_' + n++ });
      }
      saveSets();
      renderHome();
      toast(`${n}個のセットを読み込みました`);
    } catch {
      toast('読み込めませんでした(JSONファイルを指定してください)');
    }
  };
  reader.readAsText(file);
}

// ---------- ルーム作成 ----------
async function createRoom(set) {
  const songs = set.songs.filter(s => s.videoId && s.label.trim());
  if (songs.length < 2) {
    toast('曲が2曲以上あるセットで遊べます');
    return;
  }
  socket.emit('host:create', { songs }, async res => {
    if (res.error) return toast(res.error);
    room = { code: res.code, songCount: songs.length };
    $('#room-code').textContent = res.code;
    // このページと同じ場所の play.html（本番は https://9qu1.com/intro-don-karuta/play.html?room=…）
    let joinUrl = location.origin + location.pathname.replace(/[^/]*$/, '') + 'play.html?room=' + res.code;
    if (isLocalHost()) {
      // ローカル起動のときだけ、同じWi-Fiのスマホから来られるようLAN内アドレスに差し替える
      try {
        const info = await (await fetch(io.apiBase() + '/api/hostinfo')).json();
        if (info.addresses && info.addresses.length) {
          joinUrl = `http://${info.addresses[0]}:${info.port}/play.html?room=${res.code}`;
        }
      } catch {}
    }
    $('#join-url').textContent = joinUrl;
    $('#qr-img').src = io.apiBase() + '/api/qr?text=' + encodeURIComponent(joinUrl);
    $('#join-note').textContent = isLocalHost()
      ? '※ ホストと同じWi-Fiに接続している必要があります'
      : '※ どこからでも参加できます。イントロは参加者全員の端末で同時に鳴ります';
    renderQCountOptions(songs.length);
    renderLobbyPlayers([]);
    showRoomSection('lobby');
    showView('room');
    // 出題前にAPIとプレイヤーを用意しておく(表示してから作らないと再生できない環境がある)。
    // さらに無音で一度再生しておく: これをやらないと第1問だけ再生開始に2秒近くかかり、
    // 先に温まっているプレイヤー端末と音がズレる。
    $('#yt-wrap').classList.remove('hidden');
    YTAudio.unlock(songs[Math.floor(Math.random() * songs.length)].videoId);
  });
}

// ---------- 出題数の選択 ----------
function renderQCountOptions(total) {
  const wrap = $('#q-count-opts');
  wrap.innerHTML = '';
  questionCount = 0; // 既定は全部
  const choices = [5, 10, 15, 20, 30].filter(n => n < total);
  choices.push(total);
  choices.forEach(n => {
    const isAll = n === total;
    const btn = document.createElement('button');
    btn.className = 'seg-btn';
    btn.textContent = isAll ? `全${total}問` : `${n}問`;
    btn.addEventListener('click', () => {
      questionCount = isAll ? 0 : n;
      wrap.querySelectorAll('.seg-btn').forEach(b => b.classList.toggle('is-active', b === btn));
      updateQCountHint(total);
    });
    wrap.appendChild(btn);
  });
  wrap.lastElementChild.classList.add('is-active');
  updateQCountHint(total);
}

function updateQCountHint(total) {
  const n = questionCount || total;
  $('#q-count-hint').textContent = n < total
    ? `登録${total}曲からランダムに${n}曲を選んで場に並べます(遊ぶたびに顔ぶれが変わります)`
    : `登録した${total}曲すべてを場に並べます`;
}

function startGame() {
  socket.emit('host:start', { questionCount });
}

function renderLobbyPlayers(players) {
  const wrap = $('#lobby-players');
  wrap.innerHTML = '';
  $('#lobby-count').textContent = `(${players.length}人)`;
  if (players.length === 0) {
    wrap.innerHTML = '<p class="hint">参加を待っています…</p>';
  }
  for (const p of players) {
    const chip = document.createElement('span');
    chip.className = 'chip' + (p.connected ? '' : ' offline');
    chip.textContent = p.name;
    wrap.appendChild(chip);
  }
  $('#btn-start').disabled = players.filter(p => p.connected).length < 1;
}

function renderGamePlayers(players) {
  const wrap = $('#host-players');
  wrap.innerHTML = '';
  for (const p of [...players].sort((a, b) => b.score - a.score)) {
    const chip = document.createElement('span');
    chip.className = 'chip score-chip' + (p.connected ? '' : ' offline');
    chip.innerHTML = `${esc(p.name)} <b>${p.score}</b>`;
    wrap.appendChild(chip);
  }
}

// ---------- ゲーム進行 ----------
function setStatus(text, kind) {
  const el = $('#host-status');
  el.textContent = text;
  el.className = 'host-status' + (kind ? ' ' + kind : '');
}

function setQuizControls(phase) {
  // phase: 'idle'(出題可能) | 'playing'(回答受付中) | 'revealed'(答え表示済み)
  const remaining = lastSnapshot ? lastSnapshot.totalQ - lastSnapshot.qNumber : 0;
  const quizBtn = $('#btn-quiz');
  if (phase === 'playing') {
    quizBtn.disabled = true;
  } else {
    quizBtn.disabled = false;
    const nextNo = lastSnapshot ? lastSnapshot.qNumber + 1 : 1;
    quizBtn.textContent = remaining > 0
      ? `▶ 出題スタート (第${nextNo}問/全${lastSnapshot.totalQ}問)`
      : '🏁 結果発表';
  }
  $('#btn-replay').disabled = phase !== 'playing';
  $('#btn-replay-plus').disabled = phase !== 'playing';
  $('#btn-giveup').disabled = phase !== 'playing';
}

function startQuestion() {
  socket.emit('host:arm', {}, res => {
    if (res.error) return toast(res.error);
    if (res.over) return; // game:over イベント側で処理
    current = res.song;
    $('#answer-panel').classList.add('hidden');
    setStatus('🎧 全員の端末で読み込み中…');
    setQuizControls('playing');
  });
}

function showAnswer(data) {
  const panel = $('#answer-panel');
  panel.classList.remove('hidden');
  const thumb = $('#ans-thumb');
  if (data.song.thumbnail) {
    thumb.src = data.song.thumbnail;
    thumb.classList.remove('hidden');
  } else {
    thumb.classList.add('hidden');
  }
  $('#ans-result').textContent = data.winner
    ? `🏆 ${data.winner.name} が獲得! (${(data.elapsedMs / 1000).toFixed(2)}秒)`
    : '💨 誰も取れず… 流れ札';
  $('#ans-title').textContent = `正解: ${data.song.label}(${data.song.title})`;
}

// ---------- Socket イベント ----------
socket.on('players:update', players => {
  if (!room) return;
  renderLobbyPlayers(players);
  renderGamePlayers(players);
  if (lastSnapshot) lastSnapshot.players = players;
});

socket.on('game:started', snap => {
  window.kazoe?.('play'); // 遊ばれた回数
  lastSnapshot = snap;
  stopClip();
  current = null;
  $('#answer-panel').classList.add('hidden');
  renderGamePlayers(snap.players);
  renderCards($('#host-cards'), snap.cards, {});
  $('#q-progress').textContent = `全${snap.totalQ}問`;
  setStatus('準備OK!「出題スタート」を押すと全員の端末でイントロが鳴ります');
  setQuizControls('idle');
  showRoomSection('game');
});

// ---- 一斉再生: 先読み → 予約時刻に再生 ----
let pendingClip = null;
let statusTimer = null;

socket.on('question:preload', async data => {
  pendingClip = data;
  inEditorPreview = false;
  $('#yt-wrap').classList.remove('hidden');
  clearTimeout(statusTimer);
  setStatus('🎧 全員の端末で読み込み中…');
  await YTAudio.cue(data.videoId, data.start);
  socket.emit('client:cued');
});

socket.on('question:playat', ({ playAt }) => {
  if (!pendingClip) return;
  YTAudio.schedule(toLocalTime(playAt), pendingClip.start, pendingClip.duration);
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    setStatus('⏳ 回答受付中…(もう一度流すこともできます)', 'live');
  }, Math.max(0, toLocalTime(playAt) - Date.now()) + pendingClip.duration * 1000);
});

socket.on('question:live', () => {
  setStatus('🔊 イントロ再生中! みんなの端末で鳴っています', 'live');
});

socket.on('question:result', data => {
  lastSnapshot.qNumber = data.qNumber;
  lastSnapshot.totalQ = data.totalQ;
  lastSnapshot.players = data.players;
  stopClip();
  clearTimeout(statusTimer);
  showAnswer(data);
  renderGamePlayers(data.players);
  // 札の状態を更新
  const card = lastSnapshot.cards.find(c => c.id === data.cardId);
  if (card) {
    card.taken = true;
    card.takenBy = data.winner ? data.winner.name : null;
  }
  renderCards($('#host-cards'), lastSnapshot.cards, {});
  $('#q-progress').textContent = `第${data.qNumber}問 / 全${data.totalQ}問`;
  setStatus(data.winner ? `✅ ${data.winner.name} が正解!` : '💨 流れ札になりました');
  setQuizControls(data.qNumber >= data.totalQ ? 'revealed' : 'idle');
  if (data.winner) Sound.taken(); else Sound.pass();
});

socket.on('question:otetsuki', ({ name }) => {
  toast(`🙅 ${name} がお手つき!`);
  Sound.miss();
});

socket.on('question:alllocked', () => {
  setStatus('全員お手つき!「誰も取れない(答えを出す)」を押してください', 'warn');
});

socket.on('game:over', ({ ranking }) => {
  stopClip();
  renderRanking($('#over-ranking'), ranking);
  showRoomSection('over');
  Sound.fanfare();
});

socket.on('host:online', () => toast('接続が復帰しました'));

socket.on('connect', () => {
  syncClock(socket);
  // ソケット再接続時、ルームを持っていたら復帰を試みる
  if (room) {
    socket.emit('host:reclaim', { code: room.code }, res => {
      if (res.error) {
        toast(res.error);
        room = null;
        showView('home');
      }
    });
  }
});

socket.on('disconnect', () => {
  if (room) toast('⚠ サーバーとの接続が切れました。再接続中…', 4000);
});

// ---------- イベント登録 ----------
$('#btn-new-set').addEventListener('click', () => openEditor(null));
$('#btn-browse').addEventListener('click', () => { showView('public'); renderAdminBox(); renderPublicList(); });
$('#btn-admin-open').addEventListener('click', () => {
  $('#admin-form').classList.remove('hidden');
  $('#admin-off').classList.add('hidden');
  $('#admin-key').focus();
});
$('#btn-admin-cancel').addEventListener('click', () => { $('#admin-error').textContent = ''; renderAdminBox(); });
$('#btn-admin-login').addEventListener('click', adminLogin);
$('#admin-key').addEventListener('keydown', e => { if (e.key === 'Enter') adminLogin(); });
$('#btn-admin-logout').addEventListener('click', adminLogout);
$('#btn-public-reload').addEventListener('click', renderPublicList);
$('#btn-public-back').addEventListener('click', () => showView('home'));
$('#btn-publish-go').addEventListener('click', doPublish);
$('#btn-publish-cancel').addEventListener('click', closePublishDialog);
$('#btn-export').addEventListener('click', exportSets);
$('#btn-import').addEventListener('click', () => $('#file-import').click());
$('#file-import').addEventListener('change', e => {
  if (e.target.files[0]) importSets(e.target.files[0]);
  e.target.value = '';
});

$('#btn-add-url').addEventListener('click', addSongFromUrl);
$('#ed-url').addEventListener('keydown', e => { if (e.key === 'Enter') addSongFromUrl(); });
$('#btn-ed-done').addEventListener('click', saveEditor);
$('#btn-ed-cancel').addEventListener('click', () => {
  stopClip();
  editing = null;
  showView('home');
});

$('#btn-start').addEventListener('click', startGame);
$('#btn-lobby-back').addEventListener('click', () => location.reload());
$('#btn-quiz').addEventListener('click', startQuestion);
$('#btn-replay').addEventListener('click', () => {
  if (!current) return;
  socket.emit('host:replay', {});
});
$('#btn-replay-plus').addEventListener('click', () => {
  if (!current) return;
  current.duration += 2;
  socket.emit('host:replay', { duration: current.duration });
});
$('#btn-giveup').addEventListener('click', () => {
  stopClip();
  socket.emit('host:reveal');
});
$('#btn-abort').addEventListener('click', () => {
  if (confirm('ゲームを終了して結果発表しますか?')) socket.emit('host:end');
});
$('#btn-restart').addEventListener('click', startGame);
$('#btn-over-back').addEventListener('click', () => location.reload());

// ---------- 起動 ----------
mountMuteButton();
renderHome();
showView('home');
