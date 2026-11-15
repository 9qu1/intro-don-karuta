// 共通ユーティリティ
const $ = sel => document.querySelector(sel);

// 曲を追加したときの既定の再生秒数(server.js と揃えること)
const DEFAULT_DURATION = 8;

// ---- サーバーとの時計合わせ ----
// 全端末で同じ瞬間に音を鳴らすために、端末ごとの時計のズレを測っておく。
// serverTime ≒ Date.now() + clockOffset
let clockOffset = 0;

async function syncClock(socket, rounds = 5) {
  let best = null;
  for (let i = 0; i < rounds; i++) {
    const t0 = Date.now();
    const serverNow = await new Promise(resolve => {
      let settled = false;
      const done = v => { if (!settled) { settled = true; resolve(v); } };
      socket.emit('time:sync', null, done);
      setTimeout(() => done(null), 3000);
    });
    if (serverNow == null) continue;
    const t1 = Date.now();
    const rtt = t1 - t0;
    // 往路と復路が同じ長さと仮定して補正する
    const offset = serverNow + rtt / 2 - t1;
    if (!best || rtt < best.rtt) best = { rtt, offset };
  }
  if (best) clockOffset = best.offset;
  return best;
}

// サーバー時刻 → この端末のDate.now()基準の時刻
function toLocalTime(serverMs) {
  return serverMs - clockOffset;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

let toastTimer = null;
function toast(msg, ms = 2500) {
  const el = $('#toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
}

// カルタの札グリッド描画(ホスト・プレイヤー共用)
// cards: [{id, label, taken, takenBy}]
// opts: { onTap(cardId), disabled }
function renderCards(container, cards, opts = {}) {
  container.innerHTML = '';
  for (const c of cards) {
    const btn = document.createElement('button');
    btn.className = 'card';
    btn.dataset.id = c.id;
    const len = [...String(c.label)].length;
    btn.classList.add(len <= 6 ? 'f-lg' : len <= 12 ? 'f-md' : 'f-sm');
    if (c.taken) btn.classList.add('taken');
    if (!c.taken && (opts.disabled || !opts.onTap)) btn.disabled = true;

    const label = document.createElement('span');
    label.className = 'card-label';
    label.textContent = c.label;
    btn.appendChild(label);

    if (c.taken) {
      const owner = document.createElement('span');
      owner.className = 'card-owner';
      owner.textContent = c.takenBy ? c.takenBy : '流れ札';
      btn.appendChild(owner);
      btn.disabled = true;
    }

    if (opts.onTap && !c.taken) {
      btn.addEventListener('click', () => opts.onTap(c.id));
    }
    container.appendChild(btn);
  }
}

function setCardsEnabled(container, enabled) {
  for (const btn of container.querySelectorAll('.card:not(.taken)')) {
    btn.disabled = !enabled;
  }
  container.classList.toggle('cards-live', enabled);
}

// ランキング描画(ホスト・プレイヤー共用)
function renderRanking(container, ranking) {
  container.innerHTML = '';
  const medals = ['🥇', '🥈', '🥉'];
  let rank = 0, prevScore = null;
  ranking.forEach((p, i) => {
    if (p.score !== prevScore) { rank = i + 1; prevScore = p.score; }
    const row = document.createElement('div');
    row.className = 'rank-row' + (rank === 1 ? ' rank-first' : '');
    row.innerHTML = `
      <span class="rank-medal">${medals[rank - 1] || rank + '位'}</span>
      <span class="rank-name">${esc(p.name)}</span>
      <span class="rank-score">${p.score}枚</span>`;
    container.appendChild(row);
  });
}
