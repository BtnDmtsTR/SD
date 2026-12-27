'use strict';

const tacticLabels = ['İşaret yok', 'Olası', 'Elendi'];
const tacticSymbols = ['·', '+', '×'];
let practice;
let duelTacticMatch;

function simpleSecret(value) {
  return value.length > 4 && (
    value === value[0].repeat(value.length) ||
    '01234567890123456789'.includes(value) ||
    '98765432109876543210'.includes(value)
  );
}

function createSecret(length) {
  let secret;
  do {
    secret = '';
    for (const byte of crypto.getRandomValues(new Uint8Array(32))) {
      if (byte >= 250 || (secret.length === 0 && byte % 10 === 0)) continue;
      secret += byte % 10;
      if (secret.length === length) break;
    }
  } while (secret.length !== length || simpleSecret(secret));
  return secret;
}

function scorePractice(guess, secret) {
  const guessed = Array(10).fill(0);
  const hidden = Array(10).fill(0);
  const positions = [];
  for (const [index, digit] of Array.from(guess).entries()) {
    const actual = secret[index];
    if (digit === actual) positions.push(index + 1);
    else {
      guessed[Number(digit)]++;
      hidden[Number(actual)]++;
    }
  }
  return {
    guess,
    exact: positions.length,
    misplaced: guessed.reduce((count, amount, digit) => count + Math.min(amount, hidden[digit]), 0),
    positions: secret.length === 4 ? positions : []
  };
}

function renderGuessBoard(id, mode, value) {
  const board = $(id);
  const signature = mode + ':' + value;
  if (board.dataset.signature === signature) return;
  board.dataset.signature = signature;
  board.style.setProperty('--board-size', mode);
  board.replaceChildren();
  for (let index = 0; index < mode; index++) {
    board.append(make('span', 'digit-cell' + (value[index] ? ' filled' : ''), value[index] || '·'));
  }
}

function renderGuessHistory(id, mode, guesses) {
  const history = $(id);
  history.replaceChildren();
  if (mode === 4 && guesses.length > 0) {
    const known = Array(mode).fill('·');
    for (const guess of guesses) {
      for (const slot of guess.positions || []) known[slot - 1] = guess.guess[slot - 1];
    }
    const hints = make('div', 'known-hints');
    const slots = make('div', 'known-hints-slots');
    slots.style.setProperty('--digits', mode);
    known.forEach((digit, index) => {
      const slot = make('span', 'known-hint-slot' + (digit === '·' ? '' : ' found'), digit);
      slot.setAttribute('aria-label', (index + 1) + '. konum: ' + (digit === '·' ? 'bilinmiyor' : digit));
      slots.append(slot);
    });
    hints.append(make('span', 'known-hints-label', 'Bulduğun doğru konumlar'), slots);
    history.append(hints);
  }
  if (guesses.length === 0) history.append(make('div', 'notepad-empty', 'Henüz tahmin yapmadın.'));
  const best = guesses.reduce((current, attempt) => {
    if (attempt.passed) return current;
    if (!current || attempt.exact > current.exact ||
        (attempt.exact === current.exact && attempt.misplaced > current.misplaced)) return attempt;
    return current;
  }, null);
  for (let index = guesses.length - 1; index >= 0; index--) {
    const guess = guesses[index];
    const isBest = guess === best;
    const row = make('div', 'note-entry' + (isBest ? ' best-note' : ''));
    row.append(make('span', 'note-index', String(index + 1).padStart(2, '0')));
    if (guess.passed) row.append(make('span', 'note-pending', 'Süre doldu'));
    else {
      const number = make('strong', 'note-number');
      number.setAttribute('aria-label', 'Tahmin: ' + Array.from(guess.guess).join(' '));
      for (const [position, digit] of Array.from(guess.guess).entries()) {
        const exact = guess.positions.includes(position + 1);
        const character = make('span', exact ? 'digit-found' : '', digit);
        character.setAttribute('aria-hidden', 'true');
        number.append(character);
      }
      const result = make('span', 'note-result');
      if (isBest) result.append(make('span', 'best-tag', 'En iyi'));
      result.append(make('span', 'note-peg green', guess.exact + ' doğru yerde'),
        make('span', 'note-peg yellow', guess.misplaced + ' yanlış yerde'));
      row.append(number, result);
    }
    history.append(row);
  }
}

function openTactics(id, key) {
  const board = $(id);
  board.replaceChildren();
  let stored;
  try { stored = JSON.parse(storageGet('sessionStorage', key)); } catch {}
  const marks = Array.from({length: 10}, (_, digit) => [0, 1, 2].includes(stored?.[digit]) ? stored[digit] : 0);
  for (const [digit] of marks.entries()) {
    const button = make('button', 'tactic-digit', String(digit));
    button.type = 'button';
    const mark = make('span', 'tactic-symbol');
    mark.setAttribute('aria-hidden', 'true');
    button.append(mark);
    function paint() {
      button.dataset.mark = marks[digit];
      mark.textContent = tacticSymbols[marks[digit]];
      button.setAttribute('aria-label', digit + '. ' + tacticLabels[marks[digit]]);
    }
    button.addEventListener('click', () => {
      marks[digit] = (marks[digit] + 1) % 3;
      if (key) storageSet('sessionStorage', key, JSON.stringify(marks));
      paint();
    });
    paint();
    board.append(button);
  }
}

function renderDuelTactics() {
  const key = 'number-duel-tactics:' + room.id + ':' + room.round;
  if (duelTacticMatch === key) return;
  if (duelTacticMatch) storageSet('sessionStorage', duelTacticMatch, null);
  duelTacticMatch = key;
  openTactics('duelTactics', key);
}

function practiceRecordKey() {
  return 'number-duel-practice-best:' + practice.mode;
}

function updatePracticeCount() {
  $('practiceCount').textContent = practice.limit
    ? practice.guesses.length + ' / ' + practice.limit + ' tahmin'
    : practice.guesses.length + ' tahmin';
  const record = storageGet('localStorage', practiceRecordKey());
  $('practiceRecord').textContent = record ? 'En iyi derecen: ' + record + ' tahmin' : 'Bu uzunlukta rekor yok';
}

function startPractice() {
  const mode = Number($('practiceDigits').value);
  const limit = $('practiceType').value === 'challenge' ? mode + 6 : 0;
  practice = { mode, limit, secret: createSecret(mode), guesses: [], ended: false };
  const input = $('practiceInput');
  input.value = '';
  input.disabled = false;
  input.maxLength = mode;
  input.pattern = '[1-9][0-9]{' + (mode - 1) + '}';
  input.placeholder = '0'.repeat(mode);
  $('practiceGuess').disabled = false;
  $('practiceGuide').textContent = 'Süresiz · ' + mode + ' hane. İlk rakam sıfır olamaz. ' +
    (mode === 4 ? 'Doğru rakamların konumları işaretlenir.' : 'İpuçlarında yalnızca eşleşen rakam sayıları gösterilir.');
  displayMessage('practiceMessage');
  updatePracticeCount();
  renderGuessBoard('practiceBoard', mode, '');
  renderGuessHistory('practiceHistory', mode, []);
  openTactics('practiceTactics');
  input.focus();
}

function openPractice() {
  if (busy || (room && session)) return;
  show('practice');
  if (!practice) startPractice();
  else if (!practice.ended) $('practiceInput').focus();
}

$('practiceSettings').addEventListener('submit', event => {
  event.preventDefault();
  startPractice();
});

$('practiceInput').addEventListener('input', event => {
  const input = event.target;
  input.value = input.value.replace(/\D/g, '').slice(0, practice.mode);
  renderGuessBoard('practiceBoard', practice.mode, input.value);
});

$('practiceForm').addEventListener('submit', event => {
  event.preventDefault();
  if (!practice || practice.ended) return;
  const input = $('practiceInput');
  const guess = input.value;
  if (practice.guesses.some(attempt => attempt.guess === guess)) {
    displayMessage('practiceMessage', 'Bu sayıyı daha önce denedin.');
    input.select();
    return;
  }
  const score = scorePractice(guess, practice.secret);
  practice.guesses.push(score);
  const solved = score.exact === practice.mode;
  practice.ended = solved || (practice.limit > 0 && practice.guesses.length >= practice.limit);
  if (solved) {
    const best = Number(storageGet('localStorage', practiceRecordKey()));
    const record = !best || practice.guesses.length < best;
    if (record) storageSet('localStorage', practiceRecordKey(), String(practice.guesses.length));
    displayMessage('practiceMessage', 'Sayıyı ' + practice.guesses.length + ' tahminde buldun.' + (record ? ' Yeni kişisel rekor!' : ''), 'success');
  } else if (practice.ended) {
    displayMessage('practiceMessage', 'Tahmin hakların bitti. Gizli sayı ' + practice.secret + '.', 'notice');
  } else {
    displayMessage('practiceMessage', score.exact + ' doğru yerde · ' + score.misplaced + ' yanlış yerde', 'notice');
  }
  input.disabled = practice.ended;
  $('practiceGuess').disabled = practice.ended;
  if (!practice.ended) {
    input.value = '';
    input.focus();
  }
  updatePracticeCount();
  renderGuessBoard('practiceBoard', practice.mode, input.value);
  renderGuessHistory('practiceHistory', practice.mode, practice.guesses);
});
