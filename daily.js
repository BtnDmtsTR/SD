'use strict';

const dailyKey = 'number-duel-daily-v1';
const duelResultsKey = 'number-duel-results-v1';
const dayLength = 86400000;
const dailyMode = 6;
const dailyLimit = 12;
const dayLabel = new Intl.DateTimeFormat('tr-TR', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC'
});
const weekLabel = new Intl.DateTimeFormat('tr-TR', { weekday: 'short', timeZone: 'UTC' });

let daily;
let dailyMemory = {};
let resultsMemory = {};
let recordedResult;

function utcDay(timestamp = Date.now()) {
  return Math.floor(timestamp / dayLength);
}

function dailySecret(day) {
  let seed = day + 72631;
  let secret;
  do {
    secret = '';
    for (let index = 0; index < dailyMode; index++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const digit = (seed >>> 12) % (index === 0 ? 9 : 10);
      secret += index === 0 ? digit + 1 : digit;
    }
  } while (simpleSecret(secret));
  return secret;
}

function readRecords(key, fallback) {
  try {
    const raw = storageGet('localStorage', key);
    if (raw === null) return fallback;
    const value = JSON.parse(raw);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
  return fallback;
}

function readDailyEntries() {
  return readRecords(dailyKey, dailyMemory);
}

function loadDaily(day, history = readDailyEntries()) {
  const secret = dailySecret(day);
  const guesses = [];
  if (Array.isArray(history[day])) {
    const used = new Set();
    for (const value of history[day].slice(0, dailyLimit)) {
      if (typeof value !== 'string' || !/^[1-9][0-9]{5}$/.test(value) || used.has(value)) continue;
      used.add(value);
      const scored = scorePractice(value, secret);
      guesses.push(scored);
      if (scored.exact === dailyMode) break;
    }
  }
  return { day, secret, guesses, solved: guesses.at(-1)?.exact === dailyMode };
}

function dailyStatus(state) {
  if (state.solved) return 'solved';
  if (state.guesses.length >= dailyLimit) return 'missed';
  return state.guesses.length ? 'started' : 'empty';
}

function updateDailyHome() {
  const state = loadDaily(utcDay());
  const status = dailyStatus(state);
  $('dailyHomeStatus').textContent = {
    solved: 'Bugünkü bulmacayı ' + state.guesses.length + ' tahminde çözdün.',
    missed: 'Bugünkü bulmaca tamamlandı. Yarın yeni bir sayı var.',
    started: 'Kaldığın yerden devam et · ' + state.guesses.length + ' / ' + dailyLimit + ' tahmin',
    empty: 'Herkes için aynı 6 haneli bulmaca · 12 tahmin hakkı'
  }[status];
  $('dailyHomeButton').textContent = status === 'started' ? 'Devam et' : status === 'empty' ? 'Bugün oyna' : 'Sonucu gör';
}

function renderDaily() {
  const status = dailyStatus(daily);
  const finished = status === 'solved' || status === 'missed';
  const date = dayLabel.format(daily.day * dayLength);
  $('dailyDate').textContent = date;
  $('dailyCount').textContent = daily.guesses.length + ' / ' + dailyLimit + ' tahmin';
  $('dailyInput').disabled = finished;
  $('dailyGuess').disabled = finished;
  $('dailyActions').classList.toggle('hidden', !finished);
  renderGuessBoard('dailyBoard', dailyMode, $('dailyInput').value);
  renderGuessHistory('dailyHistory', dailyMode, daily.guesses);
  if (status === 'solved') {
    displayMessage('dailyMessage', 'Günün bulmacasını ' + daily.guesses.length + ' tahminde çözdün!', 'success');
  } else if (status === 'missed') {
    displayMessage('dailyMessage', 'Tahmin hakların bitti. Gizli sayı ' + daily.secret + '.', 'notice');
  } else if (status === 'started') {
    const last = daily.guesses.at(-1);
    displayMessage('dailyMessage', last.exact + ' doğru yerde · ' + last.misplaced + ' yanlış yerde', 'notice');
  } else displayMessage('dailyMessage');
}

function openDaily() {
  if (busy || (room && session)) return;
  show('daily');
  daily = loadDaily(utcDay());
  $('dailyInput').value = '';
  $('shareDailyFallback').classList.add('hidden');
  displayMessage('shareDailyStatus');
  openTactics('dailyTactics', 'number-duel-daily-notes:' + daily.day);
  renderDaily();
  if (!$('dailyInput').disabled) $('dailyInput').focus();
}

function completeOnlineRecord(state) {
  if (state.phase !== 'finished' || !state.winner) return;
  const id = state.id + ':' + state.round;
  if (recordedResult === id) return;
  recordedResult = id;
  const results = readRecords(duelResultsKey, resultsMemory);
  if (Object.hasOwn(results, id)) return;
  const result = state.winner === 'draw' ? 'draw' : state.winner === state.role ? 'win' : 'loss';
  resultsMemory = { ...results, [id]: result };
  storageSet('localStorage', duelResultsKey, JSON.stringify(resultsMemory));
}

function progressStreaks(history, today) {
  const days = Object.keys(history).map(Number)
    .filter(day => Number.isInteger(day) && day >= 0 && day <= today && dailyStatus(loadDaily(day, history)) === 'solved')
    .sort((a, b) => a - b);
  let length = 0;
  let maximum = 0;
  let last = -Infinity;
  for (const day of days) {
    length = day === last + 1 ? length + 1 : 1;
    maximum = Math.max(maximum, length);
    last = day;
  }
  const status = dailyStatus(loadDaily(today, history));
  const streak = last === today || (last === today - 1 && status !== 'missed') ? length : 0;
  return { streak, maximum, solved: days.length };
}

function renderProgress() {
  const today = utcDay();
  const history = readDailyEntries();
  const { streak, maximum, solved } = progressStreaks(history, today);
  $('currentStreak').textContent = streak;
  $('bestStreak').textContent = maximum;
  $('dailySolved').textContent = solved;
  const week = $('progressWeek');
  week.replaceChildren();
  for (let day = today - 6; day <= today; day++) {
    const state = loadDaily(day, history);
    const status = dailyStatus(state);
    const label = { solved: 'Çözüldü', missed: 'Bitti', started: 'Başlandı', empty: 'Oynanmadı' }[status];
    const date = day * dayLength;
    const cell = make('li', status + (day === today ? ' today' : ''));
    cell.setAttribute('aria-label', dayLabel.format(date) + ' · ' + label);
    cell.append(make('strong', '', weekLabel.format(date)), make('span', '', label));
    week.append(cell);
  }
  const practice = $('progressPractice');
  practice.replaceChildren();
  for (const mode of [4, 6, 8, 10]) {
    const cell = make('li', '');
    const best = Number(storageGet('localStorage', 'number-duel-practice-best:' + mode));
    cell.append(make('strong', '', mode + ' hane'), make('span', '', best > 0 ? best + ' tahmin' : 'Rekor yok'));
    practice.append(cell);
  }
  const duel = $('progressDuels');
  duel.replaceChildren();
  const counts = { win: 0, draw: 0, loss: 0 };
  for (const result of Object.values(readRecords(duelResultsKey, resultsMemory))) {
    if (Object.hasOwn(counts, result)) counts[result]++;
  }
  for (const [label, count] of [['Maç', counts.win + counts.draw + counts.loss], ['Galibiyet', counts.win], ['Beraberlik', counts.draw], ['Mağlubiyet', counts.loss]]) {
    const cell = make('li', '');
    cell.append(make('strong', '', String(count)), make('span', '', label));
    duel.append(cell);
  }
}

function openProgress() {
  if (busy || (room && session)) return;
  show('progress');
  renderProgress();
  $('progressTitle').setAttribute('tabindex', '-1');
  $('progressTitle').focus();
}

$('dailyInput').addEventListener('input', event => {
  const input = event.target;
  input.value = input.value.replace(/\D/g, '').slice(0, dailyMode);
  renderGuessBoard('dailyBoard', dailyMode, input.value);
});

$('dailyForm').addEventListener('submit', event => {
  event.preventDefault();
  const today = utcDay();
  if (today !== daily.day) {
    openDaily();
    displayMessage('dailyMessage', 'Yeni günün bulmacası açıldı.', 'notice');
    return;
  }
  const input = $('dailyInput');
  const guess = input.value;
  const history = readDailyEntries();
  daily = loadDaily(today, history);
  if (!['empty', 'started'].includes(dailyStatus(daily))) {
    renderDaily();
    return;
  }
  if (daily.guesses.some(attempt => attempt.guess === guess)) {
    displayMessage('dailyMessage', 'Bu sayıyı daha önce denedin.');
    input.select();
    return;
  }
  dailyMemory = { ...history, [today]: [...daily.guesses.map(attempt => attempt.guess), guess] };
  storageSet('localStorage', dailyKey, JSON.stringify(dailyMemory));
  daily = loadDaily(today, dailyMemory);
  input.value = '';
  renderDaily();
  if (!input.disabled) input.focus();
});

$('shareDaily').addEventListener('click', async () => {
  if (!daily || !['solved', 'missed'].includes(dailyStatus(daily))) return;
  const result = daily.solved ? daily.guesses.length + '/' + dailyLimit + ' tahminde çözdüm.' : dailyLimit + ' tahminde çözemedim.';
  const text = 'Sayı Düellosu · ' + dayLabel.format(daily.day * dayLength) + ' · ' + result;
  try {
    await navigator.clipboard.writeText(text);
    displayMessage('shareDailyStatus', 'Sonucun kopyalandı.', 'success');
  } catch {
    $('shareDailyFallback').classList.remove('hidden');
    const field = $('shareDailyText');
    field.value = text;
    field.focus();
    field.select();
  }
});

window.addEventListener('storage', event => {
  if (event.key === dailyKey && screen === 'home') updateDailyHome();
  if ([dailyKey, duelResultsKey].includes(event.key) && screen === 'progress') renderProgress();
});
