'use strict';

const $ = id => document.getElementById(id);
const apiUrl = 'https://gqffywojsqdhsbznwbkk.supabase.co/rest/v1/rpc/sd_duel_v2';
const apiKey = 'sb_publishable_QuJXkdBR6GDdU1V2hlwS6Q_8vo_n-6K';
const screens = ['home', 'setup', 'join', 'lobby', 'secret', 'game', 'practice', 'daily', 'progress'];
const soloScreens = ['practice', 'daily', 'progress'];
const sessionKey = 'number-duel-v2-room';
const nameKey = 'number-duel-player-name';
let screen = 'home';
let setupAction = 'match';
let session;
let pendingEntry;
let room;
let busy = false;
let polling = false;
let revision = 0;
let showSecret = false;
let deadline = null;
let matchDeadline = null;
let stats;
let shownResult;
let guessDraftKey;

function storageGet(storage, key) {
  try { return window[storage].getItem(key); } catch { return null; }
}

function storageSet(storage, key, value) {
  try {
    if (value === null) window[storage].removeItem(key);
    else window[storage].setItem(key, value);
  } catch {}
}

async function request(action, args = {}) {
  let response;
  try {
    response = await fetch(apiUrl, {
      method: 'POST',
      headers: { apikey: apiKey, Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...args }),
      signal: AbortSignal.timeout(8000)
    });
  } catch {
    throw new Error('Bağlantı kurulamadı. Yeniden dene.');
  }
  const payload = await response.json().catch(() => null);
  const error = response.ok ? null : payload || {};
  const data = response.ok ? payload : null;
  if (error?.code === 'PGRST202' || error?.code === '42883') {
    throw new Error('Çevrimiçi oyun için yeni Supabase kurulumu bekleniyor.');
  }
  if (error) throw new Error(error.code === 'P0001' ? error.message : 'Bağlantı kurulamadı. Yeniden dene.');
  return data;
}

function displayMessage(id, message, tone = 'error') {
  const box = $(id);
  box.replaceChildren();
  if (message) {
    const content = document.createElement('div');
    content.className = tone;
    content.textContent = message;
    box.append(content);
  }
}

function show(next) {
  if (screen === next) return;
  screen = next;
  for (const id of screens) $(id).classList.toggle('hidden', id !== next);
  if (next === 'home') {
    updateDailyHome();
    refreshStats();
  }
}

function selected(name) {
  return Number(document.querySelector('input[name="' + name + '"]:checked').value);
}

function showModeDetails() {
  const digits = selected('digits');
  const hints = digits === 4 ? 'Doğru konumlar işaretlenir.' : 'İpuçları yalnızca rakam sayılarını verir.';
  const open = setupAction === 'match' && stats?.by_settings
    ? ' Bu ayarlara uyan ' + (stats.by_settings[digits + ':' + selected('seconds')] || 0) + ' açık oda var.' : '';
  $('modeDetails').textContent = (digits + 6) + ' tahmin hakkı. ' + hints + open;
}

async function refreshStats() {
  if (screen !== 'home' && screen !== 'setup') return;
  try {
    stats = await request('stats');
    $('openRooms').textContent = stats.open;
    $('activeRooms').textContent = stats.active;
    $('statsStatus').textContent = '';
  } catch (error) {
    stats = undefined;
    $('openRooms').textContent = '–';
    $('activeRooms').textContent = '–';
    $('statsStatus').textContent = error.message + ' Antrenmanı bu sırada oynayabilirsin.';
  }
  showModeDetails();
}

function openSetup(action) {
  setupAction = action;
  $('setupTitle').textContent = action === 'match' ? 'Hızlı eşleş' : 'Özel oda oluştur';
  $('setupSubmit').textContent = action === 'match' ? 'Rakip bul' : 'Odayı oluştur';
  $('playerName').value = storageGet('localStorage', nameKey) || $('playerName').value;
  displayMessage('setupError');
  showModeDetails();
  show('setup');
  $('playerName').focus();
}

function applyState(state) {
  const previous = room;
  room = state;
  deadline = Number.isFinite(state.remaining_ms) ? performance.now() + state.remaining_ms : null;
  matchDeadline = Number.isFinite(state.match_remaining_ms) ? performance.now() + state.match_remaining_ms : null;
  setConnectionStatus('');
  displayMessage('networkMessage');
  renderChat(state);
  if (state.phase === 'closed') {
    resetSession();
    displayMessage('networkMessage', state.outcome === 'left' ? 'Diğer oyuncu odadan ayrıldı.' : 'Odanın bekleme süresi doldu.');
    return;
  }

  if (state.phase === 'waiting') {
    show('lobby');
    const isPrivate = state.visibility === 'private';
    $('matchInvite').classList.toggle('hidden', !isPrivate);
    $('lobbyTitle').textContent = isPrivate ? 'Özel oda hazır' : 'Rakip aranıyor';
    $('lobbyCode').textContent = state.invite || '';
    $('lobbyRules').textContent = roomRules(state);
    if (previous?.phase !== 'waiting') $('lobbyStatus').textContent = isPrivate
      ? 'Arkadaşın kodla katıldığında sayı seçimi başlayacak.'
      : 'Aynı ayarları seçen bir oyuncu aranıyor. 30 saniyede kimse gelmezse botla oynayacaksın.';
    renderMatchClock();
    return;
  }

  for (const id of ['secretInput', 'guessInput']) {
    $(id).maxLength = state.mode;
    $(id).pattern = '[1-9][0-9]{' + (state.mode - 1) + '}';
    $(id).placeholder = (id === 'secretInput' ? '•' : '0').repeat(state.mode);
  }

  if (state.phase === 'choosing') {
    if ($('resultDialog').open) $('resultDialog').close();
    if (previous?.phase !== 'choosing') showSecret = false;
    show('secret');
    $('botNotice').classList.toggle('hidden', !state.bot);
    $('secretRules').textContent = roomRules(state) + '. Rakamlar tekrar edebilir. İlk rakam sıfır olamaz.' +
      (state.mode > 4 ? ' Ardışık diziler ve tüm rakamları aynı olan sayılar seçilemez.' : '');
    $('secretStatus').textContent = state.my_secret ? 'Sayın kilitlendi. Rakibin bekleniyor.' : '';
    $('secretInput').disabled = Boolean(state.my_secret);
    $('lockSecret').disabled = Boolean(state.my_secret) || busy;
    $('randomSecret').disabled = Boolean(state.my_secret) || busy;
    return;
  }
  renderGame(previous);
}

function roomRules(state) {
  return state.mode + ' hane · ' + (state.seconds ? state.seconds + ' sn / tahmin' : 'Süresiz');
}

function renderGame(previous) {
  show('game');
  const finished = room.phase === 'finished';
  const myTurn = room.turn === room.role && !finished;
  $('roomBadge').textContent = roomRules(room);
  $('roundNumber').textContent = room.round + '. maç';
  const score = room.score || {host: 0, guest: 0, draws: 0};
  const rival = room.role === 'host' ? 'guest' : 'host';
  $('seriesScore').textContent = 'Seri: sen ' + score[room.role] + ' · rakip ' + score[rival] + ' · beraberlik ' + score.draws;
  $('remainingGuesses').textContent = (room.limit - room.guesses.length) + ' tahmin hakkın kaldı';
  syncGuessDraft();
  renderDuelTactics();
  $('turnBadge').textContent = finished ? 'Düello tamamlandı' : myTurn ? 'Sıra sende' : 'Rakibin oynuyor';
  $('turnHint').textContent = finished ? 'Sonucu ve tahminlerini aşağıda inceleyebilirsin.'
    : myTurn ? 'İlk rakamı sıfır olmayan ' + room.mode + ' haneli bir sayı gir.'
    : room.rival_online === false ? 'Rakibin bağlantısı kesilmiş olabilir. Yeniden bağlanması bekleniyor.'
    : room.bot ? 'Düello Botu düşünüyor.' : 'Rakibinin tahmini bekleniyor.';
  for (const side of ['host', 'guest']) {
    $(side + 'Label').textContent = room[side + '_name'] + (side === room.role ? ' (sen)' : '');
    const active = side === room.turn && !finished;
    $(side + 'Card').classList.toggle('turn', active);
    $(side + 'Turn').classList.toggle('hidden', !active);
    $(side + 'TurnText').textContent = side === room.role ? 'Sıra sende' : 'Sıra onda';
  }
  $('guessInput').disabled = !myTurn;
  $('guessBtn').disabled = !myTurn || busy;
  $('guessEditor').classList.toggle('hidden', !myTurn);
  $('reuseGuess').disabled = !room.guesses.some(guess => !guess.passed);
  $('clearGuess').disabled = !$('guessInput').value;
  $('endActions').classList.toggle('hidden', !finished);
  $('exitGame').classList.toggle('hidden', finished);
  $('hintLegend').classList.toggle('hidden', finished);
  $('rematchBtn').classList.toggle('hidden', !room.can_rematch);
  $('rematchBtn').disabled = Boolean(room.rematch);
  $('rematchBtn').textContent = room.bot ? 'Botla tekrar oyna' : 'Rövanş iste';
  $('rematchStatus').textContent = room.can_rematch
    ? room.rematch ? 'Rakibin onayı bekleniyor.' : room.rival_rematch ? 'Rakibin rövanş istiyor.' : ''
    : '';
  if (finished) {
    completeOnlineRecord(room);
    const win = room.winner === room.role;
    const result = room.winner === 'draw' ? 'Berabere!' : win ? 'Kazandın!' : 'Kaybettin.';
    const reason = { limit: ' Tahmin hakları tükendi. En iyi tahminde önce doğru konum, ardından yanlış konum sayısı karşılaştırıldı.',
      left: ' Bir oyuncu odadan ayrıldı.', solved: ' Tam isabet sonucu belirledi.' };
    const detail = (reason[room.outcome] || '').trim() + (room.rival_secret ? ' Rakibinin sayısı ' + room.rival_secret + '.' : '');
    displayMessage('gameMessage', result + ' ' + detail, win ? 'success' : 'notice');
    showResult(result, detail, win);
  } else if (room.guesses.length !== previous?.guesses.length || room.turn !== previous?.turn) {
    const last = room.guesses.at(-1);
    const message = last?.passed ? 'Süre doldu. Bu turda bir tahmin hakkı kullanıldı.'
      : last?.exact === room.mode ? 'Tam isabet! Rakibin bu turdaki son tahmini bekleniyor.' : '';
    displayMessage('gameMessage', message, 'notice');
  }
  if (!previous || previous.phase !== room.phase || previous.guesses.length !== room.guesses.length) renderHistory();
  $('opponentGuessCount').textContent = room.opponent_count + ' / ' + room.limit;
  renderOwnSecret();
  renderClock();
}


function showResult(title, detail, win) {
  const match = room.id + ':' + room.round;
  if (shownResult === match) return;
  shownResult = match;
  const dialog = $('resultDialog');
  dialog.classList.toggle('win', win);
  $('resultTitle').textContent = title;
  $('resultDetail').textContent = detail;
  $('resultIcon').textContent = win ? '✦' : room.winner === 'draw' ? '↔' : '◆';
  const celebration = $('celebration');
  celebration.replaceChildren();
  if (win && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const colors = ['#d3573f', '#ddb65d', '#70a780', '#c9839f', '#496a9a'];
    const reach = Math.min(innerWidth * .44, 310);
    for (let index = 0; index < 48; index++) {
      const piece = make('span', 'confetti');
      const tilt = index / 48 * 2 * Math.PI;
      const distance = reach * (.45 + Math.random() * .55);
      piece.style.setProperty('--piece-x', Math.round(Math.cos(tilt) * distance) + 'px');
      piece.style.setProperty('--piece-y', Math.round(Math.sin(tilt) * distance * .8 - 30) + 'px');
      piece.style.setProperty('--piece-spin', (index * 37) + 'deg');
      piece.style.setProperty('--piece-delay', (index % 8) * 28 + 'ms');
      piece.style.setProperty('--piece-color', colors[index % colors.length]);
      piece.addEventListener('animationend', () => piece.remove(), { once: true });
      celebration.append(piece);
    }
  }
  if ($('leaveDialog').open) $('leaveDialog').close();
  dialog.showModal();
}

async function requestRematch() {
  if (!session || busy || !room?.can_rematch || room.rematch) return;
  const current = session;
  busy = true;
  revision++;
  $('rematchBtn').disabled = true;
  try {
    const state = await request('rematch', { room_id: current.id, player: current.player });
    if (session === current) {
      busy = false;
      applyState(state);
    }
  } catch (error) {
    displayMessage('networkMessage', error.message);
  } finally {
    busy = false;
    $('rematchBtn').disabled = Boolean(room?.rematch);
  }
}

function renderOwnSecret() {
  $('ownSecretValue').textContent = showSecret ? room.my_secret : '•'.repeat(room.mode);
  $('secretToggle').textContent = showSecret ? 'Gizle' : 'Göster';
  $('secretToggle').setAttribute('aria-pressed', String(showSecret));
}

function renderMatchClock() {
  const clock = $('matchClock');
  const visible = screen === 'lobby' && matchDeadline !== null;
  clock.classList.toggle('hidden', !visible);
  if (!visible) return;
  const seconds = Math.max(0, Math.ceil((matchDeadline - performance.now()) / 1000));
  const label = seconds ? 'Bota geçişe ' + seconds + ' sn' : 'Bot hazırlanıyor…';
  if (clock.textContent !== label) clock.textContent = label;
}

function renderClock() {
  renderMatchClock();
  const badge = $('timerBadge');
  const visible = screen === 'game' && deadline !== null && room?.phase === 'playing';
  badge.classList.toggle('hidden', !visible);
  if (!visible) return;
  const seconds = Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
  const label = seconds + ' sn';
  if (badge.textContent !== label) badge.textContent = label;
  badge.classList.toggle('urgent', seconds <= 10);
}

function make(tag, className, content) {
  const element = document.createElement(tag);
  element.className = className;
  if (content !== undefined) element.textContent = content;
  return element;
}

function renderHistory() {
  $('guessCount').textContent = room.guesses.length + ' / ' + room.limit;
  renderGuessHistory('history', room.mode, room.guesses);
}

function syncGuessDraft() {
  const key = 'number-duel-guess:' + room.id + ':' + room.round;
  if (guessDraftKey !== key) {
    if (guessDraftKey) storageSet('sessionStorage', guessDraftKey, null);
    guessDraftKey = key;
    $('guessInput').value = (storageGet('sessionStorage', key) || '').replace(/\D/g, '').slice(0, room.mode);
  }
  if (room.phase === 'finished') storageSet('sessionStorage', key, null);
  renderGuessBoard('guessBoard', room.mode, $('guessInput').value);
}

async function enter(action, args, form, errorId) {
  if (busy) return;
  const button = form.querySelector('button[type="submit"]');
  const entryKey = JSON.stringify([action, args]);
  if (pendingEntry?.key !== entryKey) pendingEntry = { key: entryKey, player: crypto.randomUUID() };
  const entry = pendingEntry;
  busy = true;
  revision++;
  button.disabled = true;
  displayMessage(errorId);
  try {
    const state = await request(action, { ...args, player: entry.player });
    session = { id: state.id, player: entry.player };
    storageSet('sessionStorage', sessionKey, JSON.stringify(session));
    storageSet('localStorage', nameKey, args.nickname);
    pendingEntry = undefined;
    busy = false;
    applyState(state);
  } catch (error) {
    displayMessage(errorId, error.message);
  } finally {
    busy = false;
    button.disabled = false;
  }
}

async function pollRoom() {
  if (!session || busy || polling || soloScreens.includes(screen)) return;
  const current = session;
  polling = true;
  const startingRevision = revision;
  try {
    const state = await request('state', { room_id: current.id, player: current.player });
    if (session === current && startingRevision === revision && !busy && !soloScreens.includes(screen)) applyState(state);
  } catch (error) {
    if (session === current && startingRevision === revision && !soloScreens.includes(screen)) {
      if (error.message === 'Oda veya oyuncu oturumu bulunamadı.') resetSession();
      if (session) setConnectionStatus('Bağlantı bekleniyor');
      displayMessage('networkMessage', error.message);
    }
  } finally {
    polling = false;
  }
}

async function play(action, value, errorId) {
  if (!session || busy) return;
  const current = session;
  busy = true;
  revision++;
  $('guessBtn').disabled = true;
  $('lockSecret').disabled = true;
  displayMessage(errorId);
  try {
    const state = await request(action, { room_id: current.id, player: current.player, value });
    if (session !== current) return;
    $(action === 'guess' ? 'guessInput' : 'secretInput').value = '';
    if (action === 'guess' && guessDraftKey) storageSet('sessionStorage', guessDraftKey, null);
    busy = false;
    applyState(state);
  } catch (error) {
    displayMessage(errorId, error.message);
  } finally {
    busy = false;
    $('guessBtn').disabled = room?.phase !== 'playing' || room.turn !== room.role;
    $('lockSecret').disabled = Boolean(room?.my_secret);
    $('randomSecret').disabled = Boolean(room?.my_secret);
  }
}

function resetSession() {
  session = undefined;
  room = undefined;
  deadline = null;
  matchDeadline = null;
  pendingEntry = undefined;
  if (guessDraftKey) storageSet('sessionStorage', guessDraftKey, null);
  guessDraftKey = undefined;
  setConnectionStatus('');
  showSecret = false;
  renderChat();
  if ($('resultDialog').open) $('resultDialog').close();
  storageSet('sessionStorage', sessionKey, null);
  for (const id of ['secretInput', 'guessInput']) $(id).value = '';
  for (const id of ['secretError', 'gameMessage', 'networkMessage']) displayMessage(id);
  show('home');
}

async function leaveRoom() {
  if (busy) return;
  if (!session) return resetSession();
  const current = session;
  busy = true;
  revision++;
  try {
    await request('leave', { room_id: current.id, player: current.player });
    resetSession();
  } catch (error) {
    displayMessage('networkMessage', error.message);
  } finally {
    busy = false;
  }
}

document.querySelectorAll('[data-setup]').forEach(button => button.addEventListener('click', () => openSetup(button.dataset.setup)));
document.querySelectorAll('[data-show]').forEach(button => button.addEventListener('click', () => {
  if (busy) return;
  if (button.dataset.show === 'practice') return openPractice();
  if (button.dataset.show === 'daily') return openDaily();
  if (button.dataset.show === 'progress') return openProgress();
  show(button.dataset.show);
  if (screen === 'join') {
    $('guestName').value = storageGet('localStorage', nameKey) || $('guestName').value;
    displayMessage('joinError');
    $('guestName').focus();
  }
}));
document.querySelectorAll('[data-leave]').forEach(button => button.addEventListener('click', () => {
  if (room?.phase !== 'playing') return leaveRoom();
  $('leaveHint').textContent = 'Şimdi ayrılırsan bu düelloyu rakibin kazanır.';
  $('leaveDialog').returnValue = '';
  $('leaveDialog').showModal();
}));
$('leaveDialog').addEventListener('close', () => {
  if ($('leaveDialog').returnValue === 'leave') leaveRoom();
});
$('rematchBtn').addEventListener('click', requestRematch);
document.querySelectorAll('input[name="digits"], input[name="seconds"]').forEach(input => input.addEventListener('change', showModeDetails));
$('setupForm').addEventListener('submit', event => {
  event.preventDefault();
  enter(setupAction, { nickname: $('playerName').value.trim(), selection: selected('digits'), turn_seconds: selected('seconds') }, event.currentTarget, 'setupError');
});
$('joinForm').addEventListener('submit', event => {
  event.preventDefault();
  enter('join', { nickname: $('guestName').value.trim(), value: $('roomInput').value }, event.currentTarget, 'joinError');
});
for (const [form, action, input, error] of [['secretForm', 'secret', 'secretInput', 'secretError'], ['guessForm', 'guess', 'guessInput', 'gameMessage']]) {
  $(form).addEventListener('submit', event => {
    event.preventDefault();
    play(action, $(input).value, error);
  });
}
for (const id of ['secretInput', 'guessInput']) {
  $(id).addEventListener('input', event => {
    const field = event.target;
    field.value = field.value.replace(/\D/g, '').slice(0, field.maxLength);
    if (id === 'guessInput' && room) {
      if (guessDraftKey) storageSet('sessionStorage', guessDraftKey, field.value);
      renderGuessBoard('guessBoard', room.mode, field.value);
      $('clearGuess').disabled = !field.value;
    }
  });
}
$('roomInput').addEventListener('input', event => {
  const field = event.target;
  field.value = field.value.toUpperCase().replace(/[^0-9A-F]/g, '').slice(0, 12);
});
$('copyCode').addEventListener('click', async () => {
  if (!room?.invite) return;
  try {
    await navigator.clipboard.writeText(room.invite);
    $('lobbyStatus').textContent = 'Oda kodu kopyalandı.';
  } catch {
    $('lobbyStatus').textContent = 'Oda kodu: ' + room.invite;
  }
});
$('copyInvite').addEventListener('click', async () => {
  if (!room?.invite) return;
  const link = new URL(location.href);
  link.hash = 'oda=' + room.invite;
  try {
    await navigator.clipboard.writeText(link.href);
    $('lobbyStatus').textContent = 'Davet bağlantısı kopyalandı.';
  } catch {
    $('lobbyStatus').textContent = 'Oda kodu: ' + room.invite;
  }
});
$('secretToggle').addEventListener('click', () => {
  showSecret = !showSecret;
  renderOwnSecret();
});

function setGuessDraft(text, focus = false) {
  const input = $('guessInput');
  if (input.disabled) return;
  input.value = text;
  input.dispatchEvent(new Event('input'));
  if (focus) input.focus();
}

function editPadDigit(digit) {
  const input = $('guessInput');
  if (input.disabled) return;
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? input.value.length;
  if (digit === 'backspace') {
    if (start === 0 && end === 0) return;
    input.setRangeText('', start === end ? start - 1 : start, end, 'end');
  } else {
    if (input.value.length - (end - start) >= input.maxLength) return;
    input.setRangeText(digit, start, end, 'end');
  }
  input.dispatchEvent(new Event('input'));
}

for (const digit of ['1','2','3','4','5','6','7','8','9','0','backspace']) {
  const button = make('button', 'btn secondary', digit === 'backspace' ? '⌫' : digit);
  button.type = 'button';
  if (digit === 'backspace') button.setAttribute('aria-label', 'Son rakamı sil');
  button.addEventListener('click', () => editPadDigit(digit));
  $('guessPad').append(button);
}
$('clearGuess').addEventListener('click', () => setGuessDraft('', true));
$('reuseGuess').addEventListener('click', () => {
  const previous = room?.guesses.findLast(guess => !guess.passed);
  if (previous) setGuessDraft(previous.guess, true);
});

function setConnectionStatus(message) {
  const status = $('onlineStatus');
  const label = message || status.dataset.readyLabel;
  if (status.textContent !== label) status.textContent = label;
  status.classList.toggle('problem', Boolean(message));
}

$('randomSecret').addEventListener('click', () => {
  if (!room || room.my_secret || busy) return;
  const input = $('secretInput');
  input.value = createSecret(room.mode);
  input.focus();
});

document.addEventListener('DOMContentLoaded', () => {
  $('onlineStatus').dataset.readyLabel = $('onlineStatus').textContent;
  updateDailyHome();
  try { session = JSON.parse(storageGet('sessionStorage', sessionKey)); } catch {}
  if (session?.id && session?.player) pollRoom();
  else {
    session = undefined;
    const code = new URLSearchParams(location.hash.slice(1)).get('oda');
    if (/^[0-9A-F]{12}$/.test(code || '')) {
      document.querySelector('[data-show="join"]').click();
      $('roomInput').value = code;
      const clean = new URL(location.href);
      clean.hash = '';
      history.replaceState(null, '', clean);
    }
  }
  refreshStats();
  setInterval(refreshStats, 10000);
  setInterval(() => { if (screen === 'home') updateDailyHome(); }, 60000);
  setInterval(pollRoom, 1300);
  setInterval(renderClock, 250);
});
