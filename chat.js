'use strict';

const stickerThemes = [
  ['Güneş', '#f7d674', '#503808', '✦'], ['Kiraz', '#ffb8af', '#682a2d', '♥'],
  ['Okyanus', '#aad9f3', '#253d66', '≈'], ['Nane', '#ade2c4', '#254d38', '❋'],
  ['Üzüm', '#d2bbea', '#50356a', '✿'], ['Şeftali', '#ffc49e', '#743b27', '☀'],
  ['Bulut', '#e6e9f1', '#404d64', '☁'], ['Gece', '#6576b2', '#fff8d9', '☾'],
  ['Kivi', '#cfdf9b', '#374c1d', '⬟'], ['Limonata', '#fff0b0', '#644811', '⚡']
];
const stickerFaces = [
  ['Mutlu', '• •', '◡'], ['Kahkaha', '⌃ ⌃', 'ᴗ'], ['Şaşkın', '◦ ◦', '○'],
  ['Göz kırpan', '• –', '◡'], ['Sevgi dolu', '♥ ♥', 'ᴗ'], ['Düşünceli', '• ˙', '⌟'],
  ['Uykulu', '– –', 'ᵕ'], ['Üzgün', '˙ ˙', '⌢'], ['Heyecanlı', '★ ★', '▽'],
  ['Yaramaz', '⌐ ¬', 'ᴖ']
];
let chatRoom;
let chatSignature = '';
let chatBusy = false;
let lastMessageId = 0;
let chatCollapsed = storageGet('localStorage', 'number-duel-chat-hidden') === 'true';
let unreadMessages = 0;

function stickerInfo(id) {
  const offset = id - 1;
  return { theme: stickerThemes[Math.floor(offset / stickerFaces.length)], face: stickerFaces[offset % stickerFaces.length] };
}

function stickerLabel(id) {
  const { theme, face } = stickerInfo(id);
  return theme[0] + ' · ' + face[0];
}

function createSticker(id) {
  const { theme, face } = stickerInfo(id);
  const icon = make('span', 'smile');
  icon.setAttribute('role', 'img');
  icon.setAttribute('aria-label', stickerLabel(id));
  icon.style.setProperty('--face-color', theme[1]);
  icon.style.setProperty('--face-ink', theme[2]);
  for (const [style, glyph] of [['smile-eyes', face[1]], ['smile-mouth', face[2]], ['smile-mark', theme[3]]]) {
    const part = make('span', style, glyph);
    part.setAttribute('aria-hidden', 'true');
    icon.append(part);
  }
  return icon;
}

function renderStickerGrid() {
  const grid = $('stickerGrid');
  grid.replaceChildren();
  const base = Number($('stickerTheme').value) * stickerFaces.length;
  for (let index = 1; index <= stickerFaces.length; index++) {
    const id = base + index;
    const button = make('button', 'sticker-button');
    button.type = 'button';
    button.title = stickerLabel(id);
    button.setAttribute('aria-label', stickerLabel(id) + ' gönder');
    button.append(createSticker(id));
    button.addEventListener('click', () => sendChat('sticker', String(id)));
    grid.append(button);
  }
}

function renderChat(state) {
  const visible = Boolean(!state?.bot && state?.guest_name && ['choosing', 'playing', 'finished'].includes(state.phase));
  $('chatPanel').classList.toggle('hidden', !visible);
  if (!visible || chatRoom !== state.id) {
    chatRoom = visible ? state.id : undefined;
    chatSignature = '';
    lastMessageId = 0;
    unreadMessages = 0;
    paintChatToggle();
    $('chatInput').value = '';
    $('stickerPicker').open = false;
    displayMessage('chatError');
  }
  if (!visible) return;

  const messages = state.messages || [];
  const last = messages.at(-1)?.id || 0;
  if (last < lastMessageId) return;
  const signature = messages.map(message => message.id).join(',') || 'empty';
  if (signature === chatSignature) return;

  const log = $('chatLog');
  const atBottom = log.scrollHeight - log.clientHeight - log.scrollTop < 28;
  if (chatSignature === '' || chatSignature === 'empty') log.replaceChildren();
  if (messages.length === 0) log.append(make('p', 'hint', 'Henüz mesaj yok.'));
  const first = messages[0]?.id;
  while (log.firstElementChild?.dataset.messageId && Number(log.firstElementChild.dataset.messageId) < first) {
    log.firstElementChild.remove();
  }
  const fresh = messages.filter(message => message.id > lastMessageId);
  for (const message of fresh) {
    const mine = message.sender === state.role;
    const row = make('div', 'chat-row' + (mine ? ' mine' : ''));
    row.dataset.messageId = message.id;
    row.append(make('span', 'chat-name', mine ? 'Sen' : state[message.sender + '_name']));
    row.append(message.sticker ? createSticker(message.sticker) : make('p', 'chat-bubble', message.body));
    log.append(row);
  }
  if (chatCollapsed) unreadMessages += fresh.filter(message => message.sender !== state.role).length;
  paintChatToggle();
  if (atBottom || fresh.some(message => message.sender === state.role)) log.scrollTop = log.scrollHeight;
  chatSignature = signature;
  lastMessageId = last;
}

async function sendChat(action, value) {
  if (!session || chatBusy || !value) return;
  const current = session;
  chatBusy = true;
  $('chatSend').disabled = true;
  displayMessage('chatError');
  try {
    const state = await request(action, { room_id: current.id, player: current.player, value });
    if (session !== current) return;
    if (action === 'chat' && $('chatInput').value.trim() === value) $('chatInput').value = '';
    renderChat(state);
  } catch (error) {
    if (session === current) displayMessage('chatError', error.message);
  } finally {
    chatBusy = false;
    $('chatSend').disabled = false;
  }
}

stickerThemes.forEach(([name], index) => {
  const option = make('option', '', name);
  option.value = index;
  $('stickerTheme').append(option);
});
$('stickerTheme').addEventListener('change', renderStickerGrid);
$('chatForm').addEventListener('submit', event => {
  event.preventDefault();
  sendChat('chat', $('chatInput').value.trim());
});

function paintChatToggle() {
  $('chatBody').classList.toggle('hidden', chatCollapsed);
  const toggle = $('chatToggle');
  toggle.setAttribute('aria-expanded', String(!chatCollapsed));
  toggle.textContent = chatCollapsed
    ? 'Sohbeti göster' + (unreadMessages ? ' (' + unreadMessages + ' yeni)' : '')
    : 'Sohbeti gizle';
}

$('chatToggle').addEventListener('click', () => {
  chatCollapsed = !chatCollapsed;
  if (!chatCollapsed) unreadMessages = 0;
  storageSet('localStorage', 'number-duel-chat-hidden', String(chatCollapsed));
  paintChatToggle();
  if (!chatCollapsed) $('chatLog').scrollTop = $('chatLog').scrollHeight;
});

paintChatToggle();
renderStickerGrid();
