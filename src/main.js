import {
  buyCard,
  canBuyCard,
  createGame,
  discardToken,
  getCurrentPlayer,
  getPaymentOptions,
  getPermanentCounts,
  reserveBlindCard,
  reserveMarketCard,
  takeDifferent,
  takeSame,
  totalTokens,
} from './game.js';
import { AI_ACTION_DELAY_MS, AI_LEVEL_ORDER, AI_LEVELS, hydrateAIPlayers, isAIPlayer, makeAIPlayerName, runAIActions } from './ai.js';
import { GAME_VERSION, LEVEL1_TEMPLATES, LEVEL2_TEMPLATES, MARKET_SIZE, OPPORTUNITY_TEMPLATES, RESERVE_LIMIT, TASK_INFO, TASK_TYPES, TOKEN_LIMIT, TOKEN_TYPES } from './data.js';

let game = null;
let selectedDifferent = new Set();
let selectedSame = null;
let lastError = '';
const OPPORTUNITY_DISPLAY_MS = 5000;
const opportunityQueue = [];
const localDraws = new Set();
let activeOpportunity = null;
let gameOverDismissed = false;
let rulesOpen = false;
let cardCatalogOpen = false;
let setupMode = 'menu';
let rooms = [];
let roomsLoading = false;
let joiningRoomId = null;
let online = loadOnlineSession();

const LOCAL_SETUP_KEY = 'universitySplendorLocalSetup';
let localSetupDraft = null;
let onlineLobbyDraft = loadOnlineLobbyDraft();
let localAIAdvanceTimer = null;
let localAIAdvancing = false;
const chatDraftByRoom = new Map();
let pendingChatFocus = null;

const app = document.querySelector('#app');

function isOnline() {
  return Boolean(online?.room);
}

function onlineViewer() {
  return online?.room?.viewer || null;
}

function isOnlinePlayer() {
  return isOnline() && onlineViewer() && !onlineViewer().spectator && onlineViewer().playerIndex !== null;
}

function isOnlineActionTurn() {
  if (!isOnlinePlayer() || !game) return false;
  const viewer = onlineViewer();
  if (game.phase === 'player_action') return game.currentPlayerIndex === viewer.playerIndex;
  if (game.phase === 'discard_tokens') return game.pendingDiscardPlayerIndex === viewer.playerIndex;
  return false;
}


function isCurrentTurnAI() {
  if (!game || isOnline()) return false;
  const index = game.phase === 'discard_tokens' ? game.pendingDiscardPlayerIndex : game.currentPlayerIndex;
  return Number.isInteger(index) && isAIPlayer(game.players[index]);
}

function stopLocalAIQueue() {
  if (localAIAdvanceTimer) clearTimeout(localAIAdvanceTimer);
  localAIAdvanceTimer = null;
  localAIAdvancing = false;
}

function scheduleLocalAIQueue() {
  if (!game || isOnline() || localAIAdvancing || localAIAdvanceTimer) return;
  if (!isCurrentTurnAI() || game.phase === 'game_over') return;
  localAIAdvanceTimer = setTimeout(() => {
    localAIAdvanceTimer = null;
    advanceLocalAIQueue();
  }, AI_ACTION_DELAY_MS);
}

function advanceLocalAIQueue() {
  if (!game || isOnline() || localAIAdvancing) return;
  localAIAdvancing = true;
  try {
    const results = runAIActions(game, {
      maxActions: 1,
      onAction: ({ result }) => showPurchaseOpportunity(result),
    });
    if (results.length) {
      selectedDifferent.clear();
      selectedSame = null;
      save();
    }
  } catch (error) {
    lastError = `\u7535\u8111\u884c\u52a8\u5931\u8d25\uff1a${error.message || error}`;
  } finally {
    localAIAdvancing = false;
  }
  render();
}

function aiSeatFromForm(form, index) {
  const seatType = form.get(`seat${index + 1}Type`) === 'ai' ? 'ai' : 'human';
  const aiLevel = AI_LEVELS[form.get(`seat${index + 1}AI`)] ? form.get(`seat${index + 1}AI`) : 'haiku';
  return { seatType, aiLevel };
}

function formatAISeatLabel(level) {
  const normalized = AI_LEVELS[level] ? level : 'haiku';
  return AI_LEVELS[normalized].label;
}

function save() {
  if (game && !isOnline()) localStorage.setItem('universitySplendorGame', JSON.stringify(game));
}

function load() {
  const raw = localStorage.getItem('universitySplendorGame');
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw);
    return saved?.version === GAME_VERSION ? saved : null;
  } catch {
    return null;
  }
}

// Store only setup choices. Legacy saves only recorded the actual starting seat.
function setupFromGame(saved) {
  const fields = {
    playerCount: String(saved.players.length),
    firstMode: saved.firstMode === 'random' ? 'random' : 'manual',
    firstPlayerIndex: String(saved.firstPlayerIndex),
  };
  saved.players.forEach((player, i) => {
    fields[`seat${i + 1}Type`] = isAIPlayer(player) ? 'ai' : 'human';
    if (isAIPlayer(player)) fields[`seat${i + 1}AI`] = player.aiLevel;
    else fields[`p${i + 1}`] = player.name;
  });
  return fields;
}

function loadLocalSetup(saved) {
  if (saved?.players?.length) return setupFromGame(saved);
  try {
    return JSON.parse(localStorage.getItem(LOCAL_SETUP_KEY)) || {};
  } catch {
    return {};
  }
}

function defaultOnlineLobbyDraft() {
  return {
    roomName: '\u6211\u7684\u623f\u95f4',
    playerName: '\u73a9\u5bb61',
    playerCount: '2',
    firstMode: 'host',
  };
}
function loadOnlineLobbyDraft() {
  const defaults = defaultOnlineLobbyDraft();
  const raw = localStorage.getItem('universitySplendorOnlineLobbyDraft');
  if (!raw) return defaults;
  try {
    const saved = JSON.parse(raw);
    return {
      roomName: String(saved?.roomName || defaults.roomName),
      playerName: String(saved?.playerName || defaults.playerName),
      playerCount: ['2', '3', '4'].includes(String(saved?.playerCount)) ? String(saved.playerCount) : defaults.playerCount,
      firstMode: saved?.firstMode === 'random' ? 'random' : defaults.firstMode,
    };
  } catch {
    return defaults;
  }
}

function saveOnlineLobbyDraft() {
  localStorage.setItem('universitySplendorOnlineLobbyDraft', JSON.stringify(onlineLobbyDraft));
}

function updateOnlineLobbyDraftFromForm(form) {
  if (!form) return;
  const data = new FormData(form);
  onlineLobbyDraft = {
    roomName: String(data.get('roomName') || ''),
    playerName: String(data.get('playerName') || ''),
    playerCount: String(data.get('playerCount') || '2'),
    firstMode: data.get('firstMode') === 'random' ? 'random' : 'host',
  };
  saveOnlineLobbyDraft();
}

function captureTransientInputs() {
  const setup = document.querySelector('#setupForm');
  if (setup && !game) localSetupDraft = Object.fromEntries(new FormData(setup));
  updateOnlineLobbyDraftFromForm(document.querySelector('#createRoomForm'));
  const chatInput = document.querySelector('#chatForm [name="message"]');
  if (!chatInput || !online?.roomId) return;
  chatDraftByRoom.set(online.roomId, chatInput.value);
  if (document.activeElement === chatInput) {
    pendingChatFocus = {
      roomId: online.roomId,
      start: chatInput.selectionStart,
      end: chatInput.selectionEnd,
    };
  }
}

function restoreTransientInputs() {
  if (!pendingChatFocus || pendingChatFocus.roomId !== online?.roomId) {
    pendingChatFocus = null;
    return;
  }
  const chatInput = document.querySelector('#chatForm [name="message"]');
  if (!chatInput || chatInput.disabled) {
    pendingChatFocus = null;
    return;
  }
  chatInput.focus();
  const start = Math.min(pendingChatFocus.start ?? chatInput.value.length, chatInput.value.length);
  const end = Math.min(pendingChatFocus.end ?? start, chatInput.value.length);
  chatInput.setSelectionRange?.(start, end);
  pendingChatFocus = null;
}

function currentChatDraft() {
  return online?.roomId ? (chatDraftByRoom.get(online.roomId) || '') : '';
}

function setCurrentChatDraft(value) {
  if (online?.roomId) chatDraftByRoom.set(online.roomId, value);
}

function loadOnlineSession() {
  const raw = localStorage.getItem('universitySplendorOnlineSession');
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw);
    if (!saved?.roomId || !saved?.clientToken) return null;
    return { ...saved, room: null, connected: false, eventSource: null, pollTimer: null, exitTimer: null, seenFlashIds: new Set(Array.isArray(saved.seenFlashIds) ? saved.seenFlashIds : []), lastNoticeId: null };
  } catch {
    return null;
  }
}

function saveOnlineSession() {
  if (!online?.roomId || !online?.clientToken) return;
  localStorage.setItem('universitySplendorOnlineSession', JSON.stringify({ roomId: online.roomId, clientToken: online.clientToken, seenFlashIds: [...online.seenFlashIds] }));
}

function clearOnlineSession() {
  clearOpportunityAnimations();
  const roomId = online?.roomId;
  online?.eventSource?.close?.();
  if (online?.pollTimer) clearInterval(online.pollTimer);
  if (online?.exitTimer) clearTimeout(online.exitTimer);
  if (roomId) chatDraftByRoom.delete(roomId);
  online = null;
  localStorage.removeItem('universitySplendorOnlineSession');
}


async function api(path, options = {}) {
  const { timeoutMs = 15000, ...fetchOptions } = options;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(path, {
      headers: { 'Content-Type': 'application/json', ...(fetchOptions.headers || {}) },
      ...fetchOptions,
      signal: fetchOptions.signal || controller.signal,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `\u8bf7\u6c42\u5931\u8d25\uff1a${response.status}`);
    return data;
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error('\u8bf7\u6c42\u8d85\u65f6\uff0c\u8bf7\u5237\u65b0\u623f\u95f4\u5217\u8868\u540e\u91cd\u8bd5\u3002');
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function scheduleOnlineAutoExit(message, delay = 2200) {
  if (!online || online.exitTimer) return;
  lastError = message;
  online.exitTimer = window.setTimeout(() => {
    clearOnlineSession();
    game = null;
    selectedDifferent.clear();
    selectedSame = null;
    setupMode = 'online';
    refreshRooms({ clearError: false });
    render();
  }, delay);
}

function applyOnlineRoom(room, { realtime = true } = {}) {
  if (!online || room.id !== online.roomId) return;
  online.room = room;
  if (realtime) {
    online.connected = true;
    stopRoomPolling();
  }
  game = room.game || null;
  if (!room.viewer && room.status !== 'closed') {
    scheduleOnlineAutoExit('\u4f60\u5df2\u88ab\u79fb\u51fa\u623f\u95f4\uff0c\u5373\u5c06\u8fd4\u56de\u5927\u5385\u3002');
  }
  if (room.status === 'closed') {
    const message = room.flash?.message || room.notices?.[0]?.message || '\u623f\u95f4\u5df2\u7ed3\u675f\uff0c\u5373\u5c06\u8fd4\u56de\u5927\u5385\u3002';
    scheduleOnlineAutoExit(message, 2600);
  }
  if (!game) clearOpportunityAnimations();
  const flash = room.flash;
  // REST, SSE and polling can deliver the same draw, even out of order.
  // Two separate draws of the same card have different event IDs.
  if (game && flash?.type === 'opportunity') {
    showOpportunityAnimation(flash.id, flash.card, flash.message);
  }
}


async function refreshRooms({ clearError = true } = {}) {
  roomsLoading = true;
  render();
  try {
    const data = await api('/api/rooms');
    rooms = data.rooms || [];
    if (clearError) lastError = '';
  } catch (error) {
    rooms = [];
    lastError = `${error.message || error}。如果是在本机开发预览，请用 npm run serve 或 node server.js 启动带房间 API 的服务器；线上部署页面请稍后刷新重试。`;
  } finally {
    roomsLoading = false;
    render();
  }
}

async function reconnectOnlineSession() {
  if (!online?.roomId || !online?.clientToken) return;
  try {
    const data = await api(`/api/rooms/${encodeURIComponent(online.roomId)}?clientToken=${encodeURIComponent(online.clientToken)}`);
    applyOnlineRoom(data.room);
    connectRoomEvents();
  } catch (error) {
    lastError = `无法恢复线上房间：${error.message || error}`;
    clearOnlineSession();
    game = null;
  }
  render();
}


function pendingJoinToken(roomId) {
  const key = `universitySplendorPendingJoin:${roomId}`;
  let token = sessionStorage.getItem(key);
  if (!token) {
    const random = globalThis.crypto?.randomUUID?.().replace(/-/g, '').slice(0, 16).toUpperCase()
      || Math.random().toString(36).slice(2, 12).toUpperCase();
    token = `C${random}`;
    sessionStorage.setItem(key, token);
  }
  return token;
}

function startRoomPolling() {
  if (!online?.roomId || !online?.clientToken || online.pollTimer) return;
  online.pollTimer = setInterval(async () => {
    if (!online?.roomId || !online?.clientToken) return;
    try {
      const data = await api(`/api/rooms/${encodeURIComponent(online.roomId)}?clientToken=${encodeURIComponent(online.clientToken)}`);
      applyOnlineRoom(data.room, { realtime: false });
      render();
    } catch (error) {
      lastError = error.message || String(error);
      render();
    }
  }, 3000);
}

function stopRoomPolling() {
  if (!online?.pollTimer) return;
  clearInterval(online.pollTimer);
  online.pollTimer = null;
}

function connectRoomEvents() {
  if (!online?.roomId || !online?.clientToken || online.eventSource) return;
  const source = new EventSource(`/api/rooms/${encodeURIComponent(online.roomId)}/events?clientToken=${encodeURIComponent(online.clientToken)}`);
  online.eventSource = source;
  source.onopen = () => {
    if (!online) return;
    online.connected = true;
    stopRoomPolling();
    if (lastError === '线上连接已断开，浏览器正在尝试重连。') lastError = '';
  };
  source.addEventListener('room', (event) => {
    applyOnlineRoom(JSON.parse(event.data));
    selectedDifferent.clear();
    selectedSame = null;
    render();
  });
  source.onerror = () => {
    if (!online) return;
    online.connected = false;
    lastError = '线上连接已断开，浏览器正在尝试重连。';
    startRoomPolling();
    render();
  };
}

async function createOnlineRoom(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  try {
    lastError = '';
    const data = await api('/api/rooms', {
      method: 'POST',
      body: JSON.stringify({
        roomName: form.get('roomName'),
        playerName: form.get('playerName'),
        playerCount: Number(form.get('playerCount')),
        firstMode: form.get('firstMode'),
      }),
    });
    online = { roomId: data.room.id, clientToken: data.clientToken, room: data.room, connected: true, eventSource: null, pollTimer: null, exitTimer: null, seenFlashIds: new Set(), lastNoticeId: null };
    game = data.room.game || null;
    saveOnlineSession();
    connectRoomEvents();
  } catch (error) {
    lastError = error.message || String(error);
  }
  render();
}

async function joinOnlineRoom(roomId, playerName = '') {
  if (joiningRoomId) return;
  const rawName = playerName || prompt('\u8bf7\u8f93\u5165\u4f60\u7684\u73a9\u5bb6\u540d\u79f0\uff1a', '\u7ebf\u4e0a\u73a9\u5bb6');
  if (rawName === null) return;
  const name = String(rawName).trim();
  if (!name) {
    lastError = '\u8bf7\u8f93\u5165\u73a9\u5bb6\u540d\u79f0\u540e\u518d\u8fdb\u5165\u623f\u95f4\u3002';
    render();
    return;
  }
  joiningRoomId = roomId;
  render();
  const clientToken = online?.roomId === roomId ? online.clientToken : pendingJoinToken(roomId);
  try {
    lastError = '';
    const data = await api(`/api/rooms/${encodeURIComponent(roomId)}/join`, {
      method: 'POST',
      body: JSON.stringify({ playerName: name, clientToken }),
    });
    online = { roomId: data.room.id, clientToken: data.clientToken, room: data.room, connected: true, eventSource: null, pollTimer: null, exitTimer: null, seenFlashIds: new Set(), lastNoticeId: null };
    // A join snapshot contains the previous draw. The initial SSE echo is not a new draw.
    if (data.room.flash?.type === 'opportunity') online.seenFlashIds.add(data.room.flash.id);
    game = data.room.game || null;
    saveOnlineSession();
    connectRoomEvents();
  } catch (error) {
    const message = error.message || String(error);
    await refreshRooms({ clearError: false });
    lastError = message;
  } finally {
    joiningRoomId = null;
  }
  render();
}

async function startOnlineRoom() {
  try {
    lastError = '';
    const data = await api(`/api/rooms/${encodeURIComponent(online.roomId)}/start`, {
      method: 'POST',
      body: JSON.stringify({ clientToken: online.clientToken }),
    });
    applyOnlineRoom(data.room);
  } catch (error) {
    lastError = error.message || String(error);
  }
  render();
}

async function setOnlineReady(ready) {
  try {
    lastError = '';
    const data = await api(`/api/rooms/${encodeURIComponent(online.roomId)}/ready`, {
      method: 'POST',
      body: JSON.stringify({ clientToken: online.clientToken, ready }),
    });
    applyOnlineRoom(data.room);
  } catch (error) {
    lastError = error.message || String(error);
  }
  render();
}

async function kickOnlinePlayer(playerIndex) {
  const seat = online?.room?.seats?.[playerIndex];
  if (!seat?.occupied) return;
  if (!confirm(`\u786e\u5b9a\u8981\u628a ${seat.name} \u8e22\u51fa\u623f\u95f4\u5417\uff1f`)) return;
  try {
    lastError = '';
    const data = await api(`/api/rooms/${encodeURIComponent(online.roomId)}/kick`, {
      method: 'POST',
      body: JSON.stringify({ clientToken: online.clientToken, playerIndex }),
    });
    applyOnlineRoom(data.room);
  } catch (error) {
    lastError = error.message || String(error);
  }
  render();
}

async function addOnlineAI(playerIndex, aiLevel) {
  try {
    lastError = '';
    const data = await api(`/api/rooms/${encodeURIComponent(online.roomId)}/ai`, {
      method: 'POST',
      body: JSON.stringify({ clientToken: online.clientToken, playerIndex, aiLevel }),
    });
    applyOnlineRoom(data.room);
  } catch (error) {
    lastError = error.message || String(error);
  }
  render();
}

async function sendChatMessage(event) {
  event.preventDefault();
  const input = event.currentTarget.querySelector('[name="message"]');
  const message = String(input?.value || '').trim();
  if (!message) return;
  try {
    lastError = '';
    const data = await api(`/api/rooms/${encodeURIComponent(online.roomId)}/chat`, {
      method: 'POST',
      body: JSON.stringify({ clientToken: online.clientToken, message }),
    });
    if (input) input.value = '';
    const liveInput = document.querySelector('#chatForm [name="message"]');
    if (liveInput) liveInput.value = '';
    setCurrentChatDraft('');
    applyOnlineRoom(data.room);
  } catch (error) {
    lastError = error.message || String(error);
  }
  render();
}

async function sendOnlineAction(type, payload = {}) {
  try {
    lastError = '';
    const data = await api(`/api/rooms/${encodeURIComponent(online.roomId)}/actions`, {
      method: 'POST',
      body: JSON.stringify({ clientToken: online.clientToken, type, payload }),
    });
    selectedDifferent.clear();
    selectedSame = null;
    applyOnlineRoom(data.room);
  } catch (error) {
    lastError = error.message || String(error);
  }
  render();
}

function leaveOnlineRoom() {
  if (!confirm('确定要退出当前线上房间吗？')) return;
  const roomId = online?.roomId;
  const clientToken = online?.clientToken;
  if (roomId && clientToken) {
    api(`/api/rooms/${encodeURIComponent(roomId)}/leave`, {
      method: 'POST',
      body: JSON.stringify({ clientToken }),
    }).catch(() => {});
  }
  clearOnlineSession();
  stopLocalAIQueue();
  game = null;
  selectedDifferent.clear();
  selectedSame = null;
  setupMode = 'online';
  refreshRooms();
  render();
}

function runAction(fn, onlineAction) {
  if (isOnline()) {
    if (!onlineAction) {
      lastError = '该动作暂不支持线上模式。';
      render();
      return;
    }
    sendOnlineAction(onlineAction.type, onlineAction.payload);
    return;
  }
  try {
    lastError = '';
    fn();
    selectedDifferent.clear();
    selectedSame = null;
    save();
  } catch (error) {
    lastError = error.message || String(error);
  }
  render();
}

function startGame(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const playerCount = Number(form.get('playerCount'));
  const aiSeats = [];
  const names = Array.from({ length: playerCount }, (_, i) => {
    const seat = aiSeatFromForm(form, i);
    if (seat.seatType === 'ai') {
      aiSeats.push({ index: i, aiLevel: seat.aiLevel });
      return makeAIPlayerName(seat.aiLevel);
    }
    return form.get(`p${i + 1}`)?.trim() || `玩家${i + 1}`;
  });
  const firstMode = form.get('firstMode');
  const firstPlayerIndex = firstMode === 'random' ? Math.floor(Math.random() * playerCount) : Number(form.get('firstPlayerIndex'));
  game = hydrateAIPlayers(createGame({ playerCount, playerNames: names, firstPlayerIndex }), aiSeats);
  game.firstMode = firstMode;
  clearOpportunityAnimations();
  gameOverDismissed = false;
  rulesOpen = false;
  cardCatalogOpen = false;
  selectedDifferent.clear();
  selectedSame = null;
  save();
  render();
}

function resetGame() {
  if (isOnline()) {
    leaveOnlineRoom();
    return;
  }
  if (!confirm('确定要重新开始吗？将保留本局设置，并清除对局进度。')) return;
  localSetupDraft = setupFromGame(game);
  localStorage.setItem(LOCAL_SETUP_KEY, JSON.stringify(localSetupDraft));
  stopLocalAIQueue();
  game = null;
  clearOpportunityAnimations();
  gameOverDismissed = false;
  rulesOpen = false;
  cardCatalogOpen = false;
  localStorage.removeItem('universitySplendorGame');
  selectedDifferent.clear();
  selectedSame = null;
  render();
}

function render() {
  captureTransientInputs();
  if (isOnline() && !online.room) {
    renderSetup();
    return;
  }
  if (isOnline() && online.room.status === 'waiting') {
    game = null;
    renderOnlineRoom();
    return;
  }
  if (!game) {
    renderSetup();
    return;
  }
  const current = getCurrentPlayer(game);
  const viewer = onlineViewer();
  const modeText = isOnline()
    ? `线上房间 ${escapeHtml(online.room.name)}（${escapeHtml(online.room.id)}）${viewer?.spectator ? ' · 观战中' : ` · 你是 ${escapeHtml(viewer?.playerName || '')}`}`
    : `本地多人 ${GAME_VERSION}`;
  app.innerHTML = `
    ${renderRulesModal()}
    ${renderCardCatalogModal()}
    ${renderGameOver()}
    <header class="hero">
      <div>
        <h1>璀璨宝石之大学模拟器</h1>
        <p>${modeText} · 每回合四选一 · 15 开心值触发终局</p>
      </div>
      <div class="header-actions">
        ${isOnline() ? `<button id="copyRoomBtn">复制房间号</button>` : ''}
        <button id="cardCatalogBtn">卡牌图鉴</button>
        <button id="rulesBtn">规则介绍</button>
        ${isOnline() ? `<button class="danger" id="leaveOnlineBtn">退出房间</button>` : '<button id="saveBtn">保存进度</button><button class="danger" id="resetBtn">重新开始</button>'}
      </div>
    </header>

    ${renderOnlineNotice()}
    ${renderRoomAlerts()}
    ${lastError ? `<div class="toast error">${escapeHtml(lastError)}</div>` : ''}

    <main class="dashboard">
      <section class="status-grid">
        <div class="panel current">
          <h2>当前回合</h2>
          <p class="big">${escapeHtml(current.name)}</p>
          <p>第 ${game.roundNumber} 轮 · ${game.endgameTriggered ? `终局：${game.endgameTriggeredBy}` : '未终局'}</p>
        </div>
        <div class="panel">
          <h2>公共供应</h2>
          <div class="tokens">${TOKEN_TYPES.map((t) => tokenBadge(t, game.supply[t], false)).join('')}</div>
        </div>
        <div class="panel">
          <h2>牌库</h2>
          <p>一级 ${game.decks.level1.length} 张 · 二级 ${game.decks.level2.length} 张 · 机遇池 ${catalogTotal(OPPORTUNITY_TEMPLATES)} 张（有放回）</p>
          <p>市场：每级最多 ${MARKET_SIZE} 张</p>
        </div>
      </section>

      ${renderMarket()}

      <section class="lower-grid">
        ${renderPlayers()}
        ${renderPhaseControls()}
        ${renderReserved()}
        ${renderLog()}
        ${renderChatPanel()}
      </section>
    </main>
  `;
  bindEvents();
  restoreTransientInputs();
  scheduleLocalAIQueue();
}

function renderSetup() {
  stopLocalAIQueue();
  const saved = load();
  app.innerHTML = `
    ${renderRulesModal()}
    ${renderCardCatalogModal()}
    <div class="setup-top-actions">
      <button id="cardCatalogBtn">卡牌图鉴</button>
      <button id="rulesBtn">规则介绍</button>
    </div>
    <main class="setup">
      <div class="setup-card setup-card-wide">
        <h1>璀璨宝石之大学模拟器</h1>
        <p>请选择游玩模式：本地多人轮流共用一台设备，或线上多人通过房间同步游玩。</p>
        <div class="mode-switch">
          <button class="${setupMode === 'local' || setupMode === 'menu' ? 'primary' : ''}" data-mode="local">本地多人轮流</button>
          <button class="${setupMode === 'online' ? 'primary' : ''}" data-mode="online">线上多人房间</button>
        </div>
        ${setupMode === 'online' ? renderOnlineLobby() : renderLocalSetup(saved)}
      </div>
    </main>
  `;
  bindSetupEvents(saved);
  restoreTransientInputs();
}


function renderAILevelOptions(selected = 'haiku') {
  return AI_LEVEL_ORDER.map((level) => `<option value="${level}" ${selected === level ? 'selected' : ''}>${AI_LEVELS[level].label}</option>`).join('');
}

function renderLocalSeatFields(count) {
  return Array.from({ length: count }, (_, i) => `
    <div class="seat-setup" data-seat-setup="${i + 1}">
      <label>座位 ${i + 1} 类型
        <select name="seat${i + 1}Type" data-seat-type="${i + 1}">
          <option value="human">真人玩家</option>
          <option value="ai">电脑玩家</option>
        </select>
      </label>
      <label class="human-name" data-human-name="${i + 1}">玩家 ${i + 1} 名称 <input name="p${i + 1}" value="玩家${i + 1}" /></label>
      <label class="ai-level" data-ai-level-wrap="${i + 1}" style="display:none">\u7535\u8111\u5f3a\u5ea6
        <select name="seat${i + 1}AI">${renderAILevelOptions()}</select>
      </label>
    </div>
  `).join('');
}
function renderLocalSetup(saved) {
  return `
    <section class="mode-panel">
      <h2>本地多人轮流游玩</h2>
      <p class="muted">所有玩家共用当前浏览器，按回合轮流操作；可保存到浏览器本地存储。</p>
      ${saved ? '<button id="continueBtn" class="primary wide">继续上次本地进度</button>' : ''}
      <form id="setupForm">
        <label>玩家人数
          <select name="playerCount" id="playerCount">
            <option value="2">2 \u4eba</option>
            <option value="3">3 \u4eba</option>
            <option value="4">4 \u4eba</option>
          </select>
        </label>
        <div id="nameFields"></div>
        <label>\u5148\u624b\u89c4\u5219
          <select name="firstMode" id="firstMode">
            <option value="manual">手动指定</option>
            <option value="random">随机</option>
          </select>
        </label>
        <label id="firstPlayerWrap">先手玩家
          <select name="firstPlayerIndex" id="firstPlayerIndex"></select>
        </label>
        <button class="primary wide" type="submit">开始本地新游戏</button>
      </form>
    </section>
  `;
}

function renderOnlineLobby() {
  const draft = onlineLobbyDraft;
  return `
    <section class="mode-panel online-lobby">
      <h2>\u7ebf\u4e0a\u591a\u4eba\u6e38\u73a9</h2>
      <p class="muted">\u5f53\u524d\u7f51\u9875\u4f1a\u8fde\u63a5\u7ebf\u4e0a\u623f\u95f4\u670d\u52a1\u3002\u521b\u5efa\u623f\u95f4\u540e\uff0c\u628a\u672c\u9875\u9762\u5730\u5740\u6216\u623f\u95f4\u53f7\u53d1\u7ed9\u670b\u53cb\uff1b\u670b\u53cb\u9009\u62e9\u300c\u7ebf\u4e0a\u591a\u4eba\u623f\u95f4\u300d\u5373\u53ef\u770b\u5230\u5e76\u52a0\u5165\u3002\u53ea\u6709\u672c\u5730\u5f00\u53d1\u9884\u89c8\u65f6\u624d\u9700\u8981 <code>npm run serve</code> \u6216 <code>node server.js</code>\u3002</p>
      <div class="online-grid">
        <form id="createRoomForm" class="sub-card">
          <h3>\u521b\u5efa\u623f\u95f4</h3>
          <label>\u623f\u95f4\u540d\u79f0 <input name="roomName" maxlength="24" value="${escapeHtml(draft.roomName)}" /></label>
          <label>\u4f60\u7684\u540d\u79f0 <input name="playerName" maxlength="18" value="${escapeHtml(draft.playerName)}" /></label>
          <label>\u623f\u95f4\u4eba\u6570
            <select name="playerCount">
              <option value="2" ${draft.playerCount === '2' ? 'selected' : ''}>2 \u4eba</option>
              <option value="3" ${draft.playerCount === '3' ? 'selected' : ''}>3 \u4eba</option>
              <option value="4" ${draft.playerCount === '4' ? 'selected' : ''}>4 \u4eba</option>
            </select>
          </label>
          <label>\u5148\u624b\u89c4\u5219
            <select name="firstMode">
              <option value="host" ${draft.firstMode === 'host' ? 'selected' : ''}>\u623f\u4e3b\u5148\u624b</option>
              <option value="random" ${draft.firstMode === 'random' ? 'selected' : ''}>\u968f\u673a\u5148\u624b</option>
            </select>
          </label>
          <p class="muted">房主固定为真人玩家。创建房间后，可在房间等待区为空座位加入不同强度的电脑玩家。</p>
          <button class="primary wide" type="submit">\u521b\u5efa\u7ebf\u4e0a\u623f\u95f4</button>
        </form>
        <div class="sub-card">
          <div class="room-list-title">
            <h3>\u5df2\u6709\u623f\u95f4</h3>
            <button id="refreshRoomsBtn" type="button">${roomsLoading ? '\u5237\u65b0\u4e2d...' : '\u5237\u65b0'}</button>
          </div>
          <div class="rooms">
            ${rooms.length ? rooms.map(renderRoomListItem).join('') : `<p class="muted">\u6682\u65e0\u623f\u95f4\u3002\u70b9\u51fb\u5237\u65b0\uff0c\u6216\u81ea\u5df1\u521b\u5efa\u4e00\u4e2a\u623f\u95f4\u3002</p>`}
          </div>
        </div>
      </div>
    </section>
  `;
}

function renderRoomListItem(room) {
  const statusText = { waiting: '等待中', playing: '游戏中', game_over: '已结束' }[room.status] || room.status;
  const canJoin = room.status === 'waiting' && room.occupied < room.playerCount;
  const isJoining = joiningRoomId === room.id;
  const buttonText = isJoining ? '进入中...' : (canJoin ? '进入房间' : (room.status === 'waiting' ? '房间已满' : statusText));
  const buttonAttrs = !isJoining && canJoin ? `data-join-room="${escapeHtml(room.id)}"` : 'disabled';
  const hint = canJoin
    ? '可加入空位'
    : (room.status === 'waiting' ? '座位已满；如果是别人退出后的旧房间，请点刷新，服务器会自动释放离线空位。' : (room.status === 'playing' ? '游戏已开始，无法加入。' : '房间已结束，无法加入。'));
  return `
    <article class="room-item">
      <div>
        <strong>${escapeHtml(room.name)}</strong>
        <p>${escapeHtml(room.id)} &middot; ${statusText} &middot; ${room.occupied}/${room.playerCount} 人</p>
        <p class="muted">${room.seats.map((seat) => seat.occupied ? `${escapeHtml(seat.name)}${seat.isAI ? '\uff08\u7535\u8111\uff09' : ''}` : `\u7a7a\u4f4d${seat.index + 1}`).join(' / ')}</p>
        <p class="muted room-hint">${escapeHtml(hint)}</p>
      </div>
      <button ${buttonAttrs}>${buttonText}</button>
    </article>
  `;
}
function bindSeatTypeControls() {
  document.querySelectorAll('[data-seat-type]').forEach((select) => {
    const apply = () => {
      const seat = select.dataset.seatType;
      const ai = select.value === 'ai';
      const humanWrap = document.querySelector(`[data-human-name="${seat}"]`);
      const aiWrap = document.querySelector(`[data-ai-level-wrap="${seat}"]`);
      if (humanWrap) humanWrap.style.display = ai ? 'none' : 'grid';
      if (aiWrap) aiWrap.style.display = ai ? 'grid' : 'none';
    };
    select.addEventListener('change', apply);
    apply();
  });
}

function bindSetupEvents(saved) {
  bindRulesEvents();
  document.querySelectorAll('[data-mode]').forEach((btn) => btn.addEventListener('click', () => {
    setupMode = btn.dataset.mode;
    if (setupMode === 'online') refreshRooms();
    else render();
  }));
  const createRoomForm = document.querySelector('#createRoomForm');
  createRoomForm?.addEventListener('input', () => updateOnlineLobbyDraftFromForm(createRoomForm));
  createRoomForm?.addEventListener('change', () => updateOnlineLobbyDraftFromForm(createRoomForm));
  createRoomForm?.addEventListener('submit', createOnlineRoom);
  document.querySelector('#refreshRoomsBtn')?.addEventListener('click', refreshRooms);
  document.querySelectorAll('[data-join-room]').forEach((btn) => btn.addEventListener('click', () => joinOnlineRoom(btn.dataset.joinRoom)));

  const playerCount = document.querySelector('#playerCount');
  const firstMode = document.querySelector('#firstMode');
  if (playerCount && firstMode) {
    const draft = localSetupDraft ?? loadLocalSetup(saved);
    const form = document.querySelector('#setupForm');
    const firstPlayer = document.querySelector('#firstPlayerIndex');
    if (['2', '3', '4'].includes(draft.playerCount)) playerCount.value = draft.playerCount;
    firstMode.value = draft.firstMode === 'random' ? 'random' : 'manual';
    const updateFields = () => {
      const fields = { ...draft, ...Object.fromEntries(new FormData(form)) };
      const count = Number(playerCount.value);
      document.querySelector('#nameFields').innerHTML = renderLocalSeatFields(count);
      firstPlayer.innerHTML = Array.from({ length: count }, (_, i) => `<option value="${i}">座位 ${i + 1}</option>`).join('');
      for (const field of form.querySelectorAll('#nameFields input, #nameFields select, #firstPlayerIndex')) {
        const value = fields[field.name];
        if (typeof value !== 'string') continue;
        if (!field.options || Array.from(field.options).some(option => option.value === value)) field.value = value;
      }
      bindSeatTypeControls();
    };
    const updateFirst = () => {
      document.querySelector('#firstPlayerWrap').style.display = firstMode.value === 'random' ? 'none' : 'grid';
    };
    playerCount.addEventListener('change', updateFields);
    firstMode.addEventListener('change', updateFirst);
    form.addEventListener('submit', startGame);
    document.querySelector('#continueBtn')?.addEventListener('click', () => {
      game = saved;
      clearOpportunityAnimations();
      gameOverDismissed = false;
      render();
    });
    updateFields();
    updateFirst();
  }
}

function renderWaitingRoomAIControls(seat, viewer) {
  if (!viewer?.isHost || seat.occupied || seat.index === 0) return '';
  return `
    <div class="seat-ai-add">
      <label>加入电脑玩家
        <select data-ai-level-seat="${seat.index}">
          ${renderAILevelOptions('haiku')}
        </select>
      </label>
      <button type="button" class="primary seat-ai-add-btn" data-add-ai-seat="${seat.index}">\u52a0\u5165\u7535\u8111</button>
    </div>
  `;
}
function renderOnlineRoom() {
  const room = online.room;
  const viewer = onlineViewer();
  const occupied = room.seats.filter((seat) => seat.occupied).length;
  const allSeatsFilled = room.seats.every((seat) => seat.occupied);
  const allGuestsReady = room.seats.every((seat) => !seat.occupied || seat.isHost || seat.ready);
  const canStart = viewer?.isHost && allSeatsFilled && allGuestsReady;
  const readyHint = !allSeatsFilled
    ? '\u8bf7\u7b49\u5f85\u6240\u6709\u5ea7\u4f4d\u5750\u6ee1\u3002\u623f\u4e3b\u4e5f\u53ef\u4ee5\u5728\u7a7a\u5ea7\u4f4d\u52a0\u5165\u7535\u8111\u73a9\u5bb6\u3002' 
    : !allGuestsReady ? '还有玩家未准备。' : '所有玩家已准备，可以开始。';
  app.innerHTML = `
    ${renderRulesModal()}
    ${renderCardCatalogModal()}
    <header class="hero">
      <div>
        <h1>${escapeHtml(room.name)}</h1>
        <p>线上房间 ${escapeHtml(room.id)} · 等待玩家加入 · ${occupied}/${room.playerCount} 人</p>
      </div>
      <div class="header-actions">
        <button id="copyRoomBtn">复制房间号</button>
        <button id="cardCatalogBtn">卡牌图鉴</button>
        <button id="rulesBtn">规则介绍</button>
        <button class="danger" id="leaveOnlineBtn">退出房间</button>
      </div>
    </header>
    ${renderRoomAlerts()}
    ${lastError ? `<div class="toast error">${escapeHtml(lastError)}</div>` : ''}
    <main class="setup">
      <div class="setup-card setup-card-wide">
        <h2>房间等待区</h2>
        <p class="online-notice your-turn">${viewer?.spectator ? '你正在观战。' : viewer ? `你已进入房间：${escapeHtml(viewer.playerName || '')}，座位 ${(viewer.playerIndex ?? 0) + 1}。` : '你不在该房间中。'} ${online.connected ? '实时同步已连接' : '实时同步连接中，已启用自动刷新兜底'}。</p>
        <p class="muted">\u628a\u5f53\u524d\u9875\u9762\u5730\u5740\u6216\u623f\u95f4\u53f7 ${escapeHtml(room.id)} \u53d1\u7ed9\u5176\u4ed6\u73a9\u5bb6\u3002\u623f\u4e3b\u53ef\u4ee5\u5728\u7a7a\u5ea7\u4f4d\u52a0\u5165\u7535\u8111\uff1b\u9664\u623f\u4e3b\u548c\u7535\u8111\u5916\u7684\u73a9\u5bb6\u90fd\u70b9\u51fb\u201c\u51c6\u5907\u201d\u540e\uff0c\u623f\u4e3b\u624d\u80fd\u5f00\u59cb\u6e38\u620f\u3002</p>
        <div class="seat-grid">
          ${room.seats.map((seat) => `
            <article class="seat-card ${seat.occupied ? 'occupied' : ''} ${seat.ready ? 'ready' : ''}">
              <h3>座位 ${seat.index + 1}${seat.isHost ? ' · 房主' : ''}</h3>
              <p>${seat.occupied ? `${escapeHtml(seat.name)}${seat.isAI ? '\uff08\u7535\u8111\uff09' : ''}` : '\u7b49\u5f85\u52a0\u5165'}</p>
              <small>${seat.isAI ? formatAISeatLabel(seat.aiLevel) : (seat.connected ? '\u5728\u7ebf' : seat.occupied ? '\u6682\u79bb' : '\u7a7a\u4f4d')} &middot; ${seat.isHost ? '\u623f\u4e3b\u5df2\u5c31\u7eea' : seat.isAI ? '\u7535\u8111\u5df2\u51c6\u5907' : seat.occupied ? (seat.ready ? '\u5df2\u51c6\u5907' : '\u672a\u51c6\u5907') : '\u7b49\u5f85\u52a0\u5165'}</small>
              ${viewer?.isHost && seat.occupied && !seat.isHost ? `<button class="danger seat-kick" data-kick-player="${seat.index}">踢出</button>` : ''}
              ${renderWaitingRoomAIControls(seat, viewer)}
            </article>
          `).join('')}
        </div>
        ${viewer && !viewer.isHost && !viewer.spectator ? `<button id="readyOnlineBtn" class="${viewer.ready ? '' : 'primary'} wide" data-ready="${viewer.ready ? 'false' : 'true'}">${viewer.ready ? '取消准备' : '准备'}</button>` : ''}
        <p class="muted ready-hint">${escapeHtml(readyHint)}</p>
        <button id="startOnlineBtn" class="primary wide" ${canStart ? '' : 'disabled'}>${viewer?.isHost ? '开始线上游戏' : '等待房主开始'}</button>
        ${renderChatPanel()}
      </div>
    </main>
  `;
  bindEvents();
  restoreTransientInputs();
}
function renderOnlineNotice() {
  if (!isOnline()) return '';
  const viewer = onlineViewer();
  if (online.room?.status === 'closed') {
    return `<div class="online-notice danger-notice">${escapeHtml(online.room?.flash?.message || '房间已结束，即将退出。')}</div>`;
  }
  const turn = isOnlineActionTurn();
  const text = viewer?.spectator
    ? '你正在观战，不能执行游戏动作。'
    : turn ? '轮到你操作。' : '请等待其他玩家操作。';
  return `<div class="online-notice ${turn ? 'your-turn' : ''}">${escapeHtml(text)} ${online.connected ? '已连接' : '连接中断，自动重连中'}。</div>`;
}

function renderRoomAlerts() {
  if (!isOnline()) return '';
  const notices = online.room?.notices || [];
  const important = notices.filter((notice) => ['player_left', 'room_closed', 'player_kicked'].includes(notice.type)).slice(0, 2);
  if (!important.length) return '';
  return `<div class="room-alerts" aria-live="assertive">${important.map((notice) => `<div class="room-alert ${notice.type}">! ${escapeHtml(notice.message)}</div>`).join('')}</div>`;
}

function renderChatPanel() {
  if (!isOnline()) return '';
  const room = online.room;
  const viewer = onlineViewer();
  const messages = room?.chat || [];
  const canChat = Boolean(viewer) && room?.status !== 'closed';
  return `
    <section class="panel chat-panel">
      <h2>房间聊天</h2>
      <div class="chat-messages">
        ${messages.length ? messages.map((msg) => `
          <div class="chat-message ${viewer?.playerIndex === msg.playerIndex ? 'mine' : ''}">
            <strong>${escapeHtml(msg.sender || '玩家')}</strong>
            <span>${escapeHtml(new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}</span>
            <p>${escapeHtml(msg.message)}</p>
          </div>
        `).join('') : '<p class="muted">暂无聊天消息。</p>'}
      </div>
      <form id="chatForm" class="chat-form">
        <input name="message" maxlength="300" autocomplete="off" placeholder="\u8f93\u5165\u6d88\u606f\uff0c\u56de\u8f66\u53d1\u9001" value="${escapeHtml(currentChatDraft())}" ${canChat ? '' : 'disabled'} />
        <button type="submit" ${canChat ? '' : 'disabled'}>发送</button>
      </form>
    </section>
  `;
}


function showPurchaseOpportunity(purchase) {
  const draw = purchase?.opportunity;
  // Development cards are bought once. Opportunity cards are drawn with replacement.
  if (draw) showOpportunityAnimation(purchase.card.instanceId, draw.card, draw.result?.message);
}

function showOpportunityAnimation(id, card, message) {
  const seen = isOnline() ? online.seenFlashIds : localDraws;
  if (!id || !card || !message || seen.has(id)) return;
  seen.add(id);
  if (isOnline()) saveOnlineSession();
  opportunityQueue.push({ card, message });
  displayNextOpportunity();
}

function clearOpportunityAnimations() {
  localDraws.clear();
  opportunityQueue.length = 0;
  if (!activeOpportunity) return;
  clearTimeout(activeOpportunity.timer);
  activeOpportunity.overlay.remove();
  activeOpportunity = null;
}

// Keep the overlay outside #app so a board refresh cannot restart its animation.
function displayNextOpportunity() {
  if (activeOpportunity || !opportunityQueue.length) return;
  const { card, message } = opportunityQueue.shift();
  const attr = TASK_TYPES.includes(card.attribute) ? card.attribute : null;
  const text = message.replace(/^机遇「[^」]+」：/, '').replace(/。$/, '');
  const overlay = document.createElement('div');
  overlay.className = 'opportunity-overlay';
  overlay.setAttribute('role', 'status');
  overlay.style.setProperty('--opportunity-duration', OPPORTUNITY_DISPLAY_MS + 'ms');
  overlay.innerHTML = `
    <article class="opportunity-card attr-${attr || 'none'}">
      <button type="button" class="opportunity-close" aria-label="关闭机遇卡">×</button>
      <p class="opportunity-kicker">机遇卡</p>
      <h2>${escapeHtml(card.name)}</h2>
      <p class="opportunity-attr">${attributeBadge(attr, TASK_INFO[attr]?.name || '无属性')}</p>
      <p class="opportunity-message">${escapeHtml(text)}</p>
    </article>`;
  const dismiss = () => {
    if (activeOpportunity?.overlay !== overlay) return;
    clearTimeout(activeOpportunity.timer);
    overlay.remove();
    activeOpportunity = null;
    displayNextOpportunity();
  };
  overlay.querySelector('button').addEventListener('click', dismiss);
  document.body.append(overlay);
  activeOpportunity = { overlay, timer: window.setTimeout(dismiss, OPPORTUNITY_DISPLAY_MS) };
}

function renderPlayers() {
  const viewer = onlineViewer();
  return `<section class="players">${game.players.map((player, index) => {
    const permanent = getPermanentCounts(player);
    const inactive = player.active === false;
    const badges = `${index === game.currentPlayerIndex ? '<span>\u5f53\u524d</span>' : ''}${viewer?.playerIndex === index ? '<span>\u4f60</span>' : ''}${isAIPlayer(player) ? `<span>${AI_LEVELS[player.aiLevel]?.label || '电脑玩家'}</span>` : ''}${inactive ? '<span>\u5df2\u9000\u51fa</span>' : ''}`;
    return `
      <article class="panel player ${index === game.currentPlayerIndex ? 'active' : ''} ${viewer?.playerIndex === index ? 'me' : ''} ${inactive ? 'inactive' : ''}">
        <h2>${escapeHtml(player.name)} ${badges}</h2>
        <p class=\"score\">\u5f00\u5fc3\u503c ${player.happiness}</p>
        <p>\u8d44\u6e90 ${totalTokens(player.tokens)}/${TOKEN_LIMIT}</p>
        <div class="tokens small">${TOKEN_TYPES.map((t) => tokenBadge(t, player.tokens[t], true)).join('')}</div>
        <p>\u6c38\u4e45\u6298\u6263</p>
        <div class="tokens small">${TASK_TYPES.map((t) => tokenBadge(t, permanent[t], true)).join('')}</div>
        <p>\u53d1\u5c55\u5361 ${player.ownedCards.length} \u5f20 &middot; \u9884\u7559 ${player.reservedCards.length}/${RESERVE_LIMIT} \u5f20 &middot; \u5df2\u884c\u52a8 ${player.turnsTaken} \u56de\u5408</p>
      </article>
    `;
  }).join('')}</section>`;
}


function renderPhaseControls() {
  if (game.phase === 'game_over') return '';
  const canInteract = (!isOnline() || isOnlineActionTurn()) && !isCurrentTurnAI();
  if (!isOnline() && isCurrentTurnAI()) {
    const current = game.phase === 'discard_tokens' ? game.players[game.pendingDiscardPlayerIndex] : getCurrentPlayer(game);
    return `
      <section class="panel action-panel">
        <h2>\u7535\u8111\u73a9\u5bb6\u6b63\u5728\u601d\u8003</h2>
        <p>${escapeHtml(current.name)}（${AI_LEVELS[current.aiLevel]?.label || '电脑玩家'}）将在约 ${AI_ACTION_DELAY_MS / 1000} 秒后自动行动。</p>
      </section>
    `;
  }
  if (isOnline() && !canInteract) {
    const current = game.phase === 'discard_tokens' ? game.players[game.pendingDiscardPlayerIndex] : getCurrentPlayer(game);
    return `
      <section class="panel action-panel">
        <h2>等待操作</h2>
        <p>当前阶段：${phaseText(game.phase)}。</p>
        <p>请等待 ${escapeHtml(current.name)} 完成操作。</p>
      </section>
    `;
  }
  if (game.phase === 'discard_tokens') {
    const player = game.players[game.pendingDiscardPlayerIndex];
    return `
      <section class="panel action-panel highlight">
        <h2>强制弃还资源</h2>
        <p>${escapeHtml(player.name)} 当前资源 ${totalTokens(player.tokens)}/${TOKEN_LIMIT}，请弃还到 ${TOKEN_LIMIT} 张。</p>
        <div class="button-row">${TOKEN_TYPES.map((type) => `<button ${player.tokens[type] <= 0 || !canInteract ? 'disabled' : ''} data-discard="${type}">弃还${TASK_INFO[type].name}</button>`).join('')}</div>
      </section>
    `;
  }
  const currentPlayer = getCurrentPlayer(game);
  const reserveFull = currentPlayer.reservedCards.length >= RESERVE_LIMIT;
  const hasLevel1Reservable = game.decks.level1.some((card) => card.attribute);
  const hasLevel2Reservable = game.decks.level2.some((card) => card.attribute);
  return `
    <section class="panel action-panel">
      <h2>主动作</h2>
      <div class="action-block">
        <h3>拿 3 不同</h3>
        <div class="button-row">${TASK_TYPES.map((type) => `<button class="action-token select-token ${selectedDifferent.has(type) ? 'selected' : ''}" style="--token-color:${TASK_INFO[type].color}" ${game.supply[type] <= 0 || !canInteract ? 'disabled' : ''} data-toggle-different="${type}">${TASK_INFO[type].name}</button>`).join('')}</div>
        <button class="primary" ${!canInteract ? 'disabled' : ''} data-action="takeDifferent">拿所选</button>
      </div>
      <div class="action-block">
        <h3>拿 2 相同</h3>
        <div class="button-row">${TASK_TYPES.map((type) => `<button class="action-token ${selectedSame === type ? 'selected' : ''}" style="--token-color:${TASK_INFO[type].color}" ${game.supply[type] < 4 || !canInteract ? 'disabled' : ''} data-toggle-same="${type}">2${TASK_INFO[type].name}</button>`).join('')}</div>
        <button class="primary" ${!canInteract || !selectedSame || game.supply[selectedSame] < 4 ? 'disabled' : ''} data-action="takeSame">\u786e\u5b9a\u62ff\u53d6</button>
      </div>
      <div class="action-block">
        <h3>盲预留</h3>
        <button ${reserveFull || !hasLevel1Reservable || !canInteract ? 'disabled' : ''} data-blind-reserve="1">盲预留一级牌</button>
        <button ${reserveFull || !hasLevel2Reservable || !canInteract ? 'disabled' : ''} data-blind-reserve="2">盲预留二级牌</button>
      </div>
    </section>
  `;
}


function renderMarket() {
  return `
    <section class="market">
      ${renderMarketLevel(2, '复杂事件（二级）')}
      ${renderMarketLevel(1, '简单事件（一级）')}
    </section>
  `;
}

function renderMarketLevel(level, title) {
  const key = level === 1 ? 'level1' : 'level2';
  return `
    <div class="panel">
      <h2>${title}</h2>
      <div class="cards">${game.market[key].map((card) => renderCard(card, { source: 'market', level })).join('')}</div>
    </div>
  `;
}

function renderReserved() {
  const player = getCurrentPlayer(game);
  return `
    <section class="panel">
      <h2>${escapeHtml(player.name)} 的预留卡</h2>
      <div class="cards reserved-cards">${player.reservedCards.length ? player.reservedCards.map((card) => renderCard(card, { source: 'reserved' })).join('') : '<p class="muted">暂无预留卡</p>'}</div>
    </section>
  `;
}

function renderCard(card, { source, level } = {}) {
  const player = game ? getCurrentPlayer(game) : null;
  const canInteract = (!isOnline() || isOnlineActionTurn()) && !isCurrentTurnAI();
  const affordable = player && game.phase === 'player_action' && canBuyCard(player, card);
  const purchasable = affordable && canInteract;
  const options = player ? getPaymentOptions(player, card) : [];
  const attr = card.attribute ? TASK_INFO[card.attribute].name : '无属性';
  const attrKey = card.attribute || 'none';
  const reservable = Boolean(card.attribute);
  const reserveDisabled = game.phase !== 'player_action' || getCurrentPlayer(game).reservedCards.length >= RESERVE_LIMIT || !reservable || !canInteract;
  return `
    <article class="card level-${card.level} attr-${attrKey} ${affordable ? 'can-buy' : ''}">
      <div class="card-top">
        <strong>${escapeHtml(card.name)}</strong>
        <span>+${card.happiness || 0}</span>
      </div>
      <p>等级 ${card.level} · 属性：${attributeBadge(card.attribute, attr)}</p>
      <p class="cost-line">成本：${renderCostBadges(card)}</p>
      <p class="muted">${affordable ? options[0]?.label || '可赢取' : '当前不可赢取'}</p>
      <div class="card-actions">
        <button ${!purchasable ? 'disabled' : ''} data-buy="${card.instanceId}">赢取</button>
        ${source === 'market' ? `<button ${reserveDisabled ? 'disabled' : ''} title="${reservable ? '预留该发展卡' : '无属性发展卡不能预留'}" data-reserve="${card.instanceId}" data-level="${level}">${reservable ? '预留' : '不可预留'}</button>` : ''}
      </div>
    </article>
  `;
}
function attributeBadge(type, label) {
  const key = type || 'none';
  return `<span class="cost-badge attr-chip cost-${key}">${escapeHtml(label)}</span>`;
}

function renderCostBadges(card) {
  if (card.flexCost?.type === 'abc-total') {
    return `<span class="cost-badges"><span class="cost-badge cost-a">学习</span><span class="cost-badge cost-b">科研</span><span class="cost-badge cost-c">学工</span><span class="cost-note">合计 ${card.flexCost.amount}</span></span>`;
  }
  if (card.flexCost?.type === 'same-kind') {
    return `<span class="cost-badges"><span class="cost-badge cost-any">任意同种</span><span class="cost-note">合计 ${card.flexCost.amount}</span></span>`;
  }
  const badges = TASK_TYPES
    .filter((type) => card.cost?.[type])
    .map((type) => `<span class="cost-badge cost-${type}">${TASK_INFO[type].name}<b>${card.cost[type]}</b></span>`);
  return badges.length ? `<span class="cost-badges">${badges.join('')}</span>` : '<span class="cost-badges"><span class="cost-badge cost-none">无</span></span>';
}

function renderLog() {
  return `
    <section class="panel log-panel">
      <h2>日志</h2>
      <ol>${game.log.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ol>
    </section>
  `;
}



function cardCopies(template) {
  return template.copies ?? 1;
}

function catalogTotal(templates) {
  return templates.reduce((sum, template) => sum + cardCopies(template), 0);
}

function formatAttribute(attribute) {
  return attribute ? `${TASK_INFO[attribute].name} ${attribute}` : '\u65e0\u5c5e\u6027';
}

function formatCost(cost = {}, flexCost = null) {
  const parts = TASK_TYPES.filter((type) => cost[type]).map((type) => `${TASK_INFO[type].name}${type}\u00d7${cost[type]}`);
  if (flexCost?.type === 'abc-total') parts.push('\u5b66\u4e60/\u79d1\u7814/\u5b66\u5de5\u5408\u8ba1 15');
  if (flexCost?.type === 'same-kind') parts.push('\u4efb\u610f\u540c\u79cd\u7c7b\u5408\u8ba1 8');
  return parts.length ? parts.join('\u3001') : '\u65e0';
}


function formatOpportunityAttribute(card) {
  if (card.effect === 'poverty-grant') return '\u65e0\u5c5e\u6027\uff08\u91d1\u8272\uff09';
  return formatAttribute(card.attribute);
}

function formatOpportunityEffect(card) {
  if (card.effect === 'poverty-grant') {
    return '目前阶段得分+永久发展卡数量唯一最少的玩家获得最多 1 张万能卡；并列时无人获得奖励；若场上没有万能卡也无法获得奖励。';
  }
  return `${TASK_INFO[card.attribute].name}永久属性唯一最多者获得最多 2 张${TASK_INFO[card.attribute].name}任务卡；并列时无人获得奖励。`;
}

function renderCatalogSummary(templates) {
  const counts = TASK_TYPES.map((type) => ({ type, count: templates.filter((card) => card.attribute === type).reduce((sum, card) => sum + cardCopies(card), 0) }));
  const noneCount = templates.filter((card) => !card.attribute).reduce((sum, card) => sum + cardCopies(card), 0);
  return `
    <div class="catalog-summary">
      <span>\u603b\u8ba1 ${catalogTotal(templates)} \u5f20</span>
      ${counts.map(({ type, count }) => `<span>${TASK_INFO[type].name}${type}\uff1a${count}</span>`).join('')}
      ${noneCount ? `<span>\u65e0\u5c5e\u6027\uff1a${noneCount}</span>` : ''}
    </div>
  `;
}

function renderDevelopmentCatalog(title, templates) {
  return `
    <section class="catalog-section">
      <h3>${title}\uff08${templates.length} \u79cd / ${catalogTotal(templates)} \u5f20\uff09</h3>
      ${renderCatalogSummary(templates)}
      <div class="catalog-table-wrap">
        <table class="catalog-table">
          <thead>
            <tr><th>ID</th><th>\u540d\u79f0</th><th>\u5c5e\u6027</th><th>\u6210\u672c</th><th>\u5f00\u5fc3\u503c</th><th>\u6570\u91cf</th></tr>
          </thead>
          <tbody>
            ${templates.map((card) => `
              <tr>
                <td><code>${escapeHtml(card.id)}</code></td>
                <td>${escapeHtml(card.name)}</td>
                <td>${escapeHtml(formatAttribute(card.attribute))}</td>
                <td>${escapeHtml(formatCost(card.cost, card.flexCost))}</td>
                <td>${card.happiness || 0}</td>
                <td>${cardCopies(card)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </section>
  `;
}

function renderOpportunityCatalog() {
  const total = catalogTotal(OPPORTUNITY_TEMPLATES);
  return `
    <section class="catalog-section catalog-section-full">
      <h3>\u673a\u9047\u5361\uff08${OPPORTUNITY_TEMPLATES.length} \u79cd / ${total} \u5f20\uff0c\u6709\u653e\u56de\u62bd\u53d6\uff09</h3>
      ${renderCatalogSummary(OPPORTUNITY_TEMPLATES)}
      <div class="catalog-table-wrap">
        <table class="catalog-table">
          <thead>
            <tr><th>ID</th><th>\u540d\u79f0</th><th>\u5bf9\u5e94\u5c5e\u6027</th><th>\u6570\u91cf</th><th>\u6548\u679c</th></tr>
          </thead>
          <tbody>
            ${OPPORTUNITY_TEMPLATES.map((card) => `
              <tr>
                <td><code>${escapeHtml(card.id)}</code></td>
                <td>${escapeHtml(card.name)}</td>
                <td>${escapeHtml(formatOpportunityAttribute(card))}</td>
                <td>${cardCopies(card)}</td>
                <td>${escapeHtml(formatOpportunityEffect(card))}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </section>
  `;
}

function renderCardCatalogModal() {
  if (!cardCatalogOpen) return '';
  return `
    <div class="rules-overlay" id="cardCatalogOverlay" role="dialog" aria-modal="true" aria-labelledby="cardCatalogTitle">
      <article class="rules-modal catalog-modal">
        <button class="rules-close" id="cardCatalogCloseBtn" aria-label="\u5173\u95ed\u5361\u724c\u56fe\u9274">\u00d7</button>
        <header class="rules-modal-header">
          <p class="rules-kicker">\u516c\u5f00\u724c\u6c60\u4fe1\u606f</p>
          <h2 id="cardCatalogTitle">\u5361\u724c\u56fe\u9274</h2>
          <p>\u4e0b\u8868\u5217\u51fa\u672c\u7248\u672c\u4e00\u7ea7\u3001\u4e8c\u7ea7\u53d1\u5c55\u5361\u4ee5\u53ca\u673a\u9047\u5361\u7684\u79cd\u7c7b\u548c\u6570\u91cf\uff0c\u4fbf\u4e8e\u73a9\u5bb6\u4f30\u7b97\u5269\u4f59\u724c\u6c60\u548c\u9009\u62e9\u6700\u4f18\u7b56\u7565\u3002</p>
        </header>
        <div class="catalog-content">
          ${renderDevelopmentCatalog('\u4e00\u7ea7\u53d1\u5c55\u5361', LEVEL1_TEMPLATES)}
          ${renderDevelopmentCatalog('\u4e8c\u7ea7\u53d1\u5c55\u5361', LEVEL2_TEMPLATES)}
          ${renderOpportunityCatalog()}
        </div>
      </article>
    </div>
  `;
}

function renderRulesModal() {
  if (!rulesOpen) return '';
  return `
    <div class="rules-overlay" id="rulesOverlay" role="dialog" aria-modal="true" aria-labelledby="rulesTitle">
      <article class="rules-modal">
        <button class="rules-close" id="rulesCloseBtn" aria-label="\u5173\u95ed\u89c4\u5219\u4ecb\u7ecd">\u00d7</button>
        <header class="rules-modal-header">
          <p class="rules-kicker">\u65b0\u624b\u5feb\u901f\u4e0a\u624b</p>
          <h2 id="rulesTitle">\u89c4\u5219\u4ecb\u7ecd</h2>
          <p>\u8fd9\u662f\u4e00\u6b3e\u4ee5\u300a\u7480\u74a8\u5b9d\u77f3\u300b\u4e3a\u6838\u5fc3\u7684\u5927\u5b66\u4e3b\u9898\u5361\u724c\u6e38\u620f\uff1a\u6536\u96c6\u4efb\u52a1\u5361\uff0c\u8d62\u53d6\u53d1\u5c55\u5361\uff0c\u7d2f\u79ef\u5f00\u5fc3\u503c\u3002</p>
        </header>
        <div class="rules-content">
          <section>
            <h3>1. \u6e38\u620f\u76ee\u6807</h3>
            <p>\u73a9\u5bb6\u8f6e\u6d41\u884c\u52a8\uff0c\u901a\u8fc7\u8d62\u53d6\u53d1\u5c55\u5361\u83b7\u5f97\u5f00\u5fc3\u503c\u3002\u4efb\u4e00\u73a9\u5bb6\u8fbe\u5230 <strong>15 \u5f00\u5fc3\u503c</strong> \u540e\u89e6\u53d1\u7ec8\u5c40\uff0c\u8865\u9f50\u5230\u6bcf\u4f4d\u73a9\u5bb6\u884c\u52a8\u6b21\u6570\u76f8\u540c\u540e\u7ed3\u7b97\u3002</p>
          </section>
          <section>
            <h3>2. \u8d44\u6e90\u4e0e\u5c5e\u6027</h3>
            <p>\u4efb\u52a1\u5361\u6709 5 \u79cd\uff1a\u5b66\u4e60 a\u3001\u79d1\u7814 b\u3001\u5b66\u5de5 c\u3001\u793e\u4ea4 d\u3001\u5a31\u4e50 e\u3002\u4e07\u80fd\u5361\u53ef\u4ee5\u4ee3\u66ff\u4efb\u610f\u4e00\u79cd\u4efb\u52a1\u5361\u652f\u4ed8\u6210\u672c\u3002</p>
            <div class="rules-token-row">${TASK_TYPES.map((type) => tokenBadge(type, TASK_INFO[type].name, true)).join('')}${tokenBadge('wild', TASK_INFO.wild.name, true)}</div>
          </section>
          <section>
            <h3>3. \u6bcf\u56de\u5408\u53ea\u80fd\u505a 1 \u4e2a\u4e3b\u52a8\u4f5c</h3>
            <ul>
              <li><strong>\u62ff 3 \u4e0d\u540c</strong>\uff1a\u4ece\u4f9b\u5e94\u4e2d\u62ff 3 \u79cd\u4e0d\u540c\u666e\u901a\u4efb\u52a1\u5361\u3002</li>
              <li><strong>\u62ff 2 \u76f8\u540c</strong>\uff1a\u67d0\u79cd\u666e\u901a\u4efb\u52a1\u5361\u4f9b\u5e94\u81f3\u5c11 4 \u5f20\u65f6\uff0c\u53ef\u62ff\u8be5\u79cd 2 \u5f20\u3002</li>
              <li><strong>\u9884\u7559\u53d1\u5c55\u5361</strong>\uff1a\u53ef\u9884\u7559\u4e00\u5f20\u6709\u5c5e\u6027\u53d1\u5c55\u5361\u6216\u76f2\u9884\u7559\u724c\u5e93\u4e2d\u7684\u6709\u5c5e\u6027\u5361\uff0c\u6700\u591a 3 \u5f20\uff1b\u82e5\u4e07\u80fd\u5361\u6709\u4f9b\u5e94\uff0c\u9884\u7559\u65f6\u83b7\u5f97 1 \u5f20\u4e07\u80fd\u5361\u3002</li>
              <li><strong>\u8d62\u53d6\u53d1\u5c55\u5361</strong>\uff1a\u652f\u4ed8\u6210\u672c\uff0c\u8d62\u53d6\u5e02\u573a\u6216\u81ea\u5df1\u9884\u7559\u533a\u7684 1 \u5f20\u53d1\u5c55\u5361\u3002</li>
            </ul>
          </section>
          <section>
            <h3>4. \u53d1\u5c55\u5361\u548c\u6298\u6263</h3>
            <p>\u53d1\u5c55\u5361\u662f\u4e3b\u8981\u7684\u5f97\u5206\u548c\u6298\u6263\u6765\u6e90\uff0c\u724c\u9762\u4e0a\u4f1a\u663e\u793a\u300c\u5c5e\u6027\u300d\u3001\u300c\u6210\u672c\u300d\u548c\u300c\u5f00\u5fc3\u503c\u300d\u3002</p>
            <ul>
              <li><strong>\u6210\u672c</strong>\uff1a\u8868\u793a\u8d62\u53d6\u8fd9\u5f20\u5361\u9700\u8981\u652f\u4ed8\u7684\u4efb\u52a1\u5361\u6570\u91cf\u3002\u4f8b\u5982\u6210\u672c\u5199\u7740\u300c\u5b66\u4e60 2\u3001\u793e\u4ea4 1\u300d\uff0c\u5c31\u9700\u8981\u4ea4\u56de 2 \u5f20\u5b66\u4e60\u548c 1 \u5f20\u793e\u4ea4\u4efb\u52a1\u5361\u3002</li>
              <li><strong>\u5f00\u5fc3\u503c</strong>\uff1a\u5361\u724c\u53f3\u4e0a\u89d2\u7684\u6570\u5b57\u662f\u8fd9\u5f20\u5361\u63d0\u4f9b\u7684\u5f00\u5fc3\u503c\u3002\u8d62\u53d6\u540e\u7acb\u5373\u52a0\u5230\u73a9\u5bb6\u603b\u5f00\u5fc3\u503c\uff0c\u7528\u4e8e\u89e6\u53d1 15 \u5f00\u5fc3\u503c\u7ec8\u5c40\u548c\u6700\u7ec8\u80dc\u8d1f\u7ed3\u7b97\u3002\u6ca1\u6709\u6570\u5b57\u6216\u4e3a 0 \u5219\u4e0d\u52a0\u5206\u3002</li>
              <li><strong>\u6298\u6263</strong>\uff1a\u6709\u5c5e\u6027\u53d1\u5c55\u5361\u8d62\u53d6\u540e\u4f1a\u6210\u4e3a\u6c38\u4e45\u5c5e\u6027\uff0c\u4eca\u540e\u652f\u4ed8\u5bf9\u5e94\u5c5e\u6027\u6210\u672c\u65f6\uff0c\u6bcf\u5f20\u53ef\u62b5\u6263 1 \u70b9\u3002\u4e07\u80fd\u5361\u53ef\u5728\u6298\u6263\u540e\u8865\u8db3\u4efb\u610f\u4e00\u79cd\u4e0d\u591f\u7684\u6210\u672c\u3002</li>
              <li><strong>\u65e0\u5c5e\u6027\u5361</strong>\uff1a\u53ef\u4ee5\u8d62\u53d6\u5e76\u83b7\u5f97\u724c\u9762\u5f00\u5fc3\u503c\uff0c\u4f46\u4e0d\u63d0\u4f9b\u6c38\u4e45\u5c5e\u6027\uff0c\u4e5f\u4e0d\u80fd\u9884\u7559\u3002</li>
            </ul>
          </section>
          <section>
            <h3>5. \u7279\u6b8a\u6210\u672c</h3>
            <ul>
              <li><strong>\u4fdd\u7814\u4e0a\u5cb8</strong>\uff1a\u5b66\u4e60/\u79d1\u7814/\u5b66\u5de5\u5408\u8ba1 15\uff0c\u4eab\u53d7 a/b/c \u6c38\u4e45\u5c5e\u6027\u603b\u6298\u6263\u3002</li>
              <li><strong>\u5bbf\u820d\u9886\u8896</strong>\uff1a\u9009\u62e9\u4efb\u610f\u4e00\u79cd\u666e\u901a\u4efb\u52a1\u5361\u5408\u8ba1 8\uff0c\u4eab\u53d7\u6240\u9009\u5c5e\u6027\u6298\u6263\uff0c\u53ef\u7528\u4e07\u80fd\u5361\u8865\u8db3\u3002</li>
              <li><strong>\u4e30\u5bcc\u751f\u6d3b</strong>\uff1a\u6309\u56fa\u5b9a\u6210\u672c\u652f\u4ed8\uff1a\u5b66\u4e60 3\u3001\u79d1\u7814 3\u3001\u5b66\u5de5 3\u3001\u793e\u4ea4 3\u3001\u5a31\u4e50 3\u3002</li>
            </ul>
          </section>
          <section>
            <h3>6. \u673a\u9047\u5361\uff08\u5f3a\u5236\u6267\u884c\uff09</h3>
            <p>\u6bcf\u6b21\u8d62\u53d6\u5f00\u5fc3\u503c\u5927\u4e8e 0 \u7684\u53d1\u5c55\u5361\u540e\uff0c\u7a0b\u5e8f\u4f1a\u5f3a\u5236\u6267\u884c 1 \u5f20\u673a\u9047\u5361\u3002\u673a\u9047\u5361\u4ece\u5b8c\u6574 5 \u5f20\u5361\u6c60\u4e2d\u6709\u653e\u56de\u968f\u673a\u62bd\u53d6\uff0c\u5176\u4e2d\u300c\u4f18\u5e72\u7b54\u8fa9\u300d\u6709 2 \u5f20\u3002</p>
            <p>\u7ed3\u7b97\u65f6\u6bd4\u8f83\u673a\u9047\u5361\u5bf9\u5e94\u5c5e\u6027\u7684\u6c38\u4e45\u6570\u91cf\uff1a\u82e5\u6709\u552f\u4e00\u6700\u591a\u8005\uff0c\u8be5\u73a9\u5bb6\u83b7\u5f97\u6700\u591a 2 \u5f20\u5bf9\u5e94\u4efb\u52a1\u5361\uff1b\u82e5\u5e76\u5217\u6700\u591a\uff0c\u5219\u65e0\u4eba\u83b7\u5f97\u5956\u52b1\u3002</p>
          </section>
          <section>
            <h3>7. \u8d44\u6e90\u4e0a\u9650\u4e0e\u80dc\u8d1f</h3>
            <p>\u4efb\u610f\u73a9\u5bb6\u5728\u56de\u5408\u7ed3\u7b97\u4e2d\u8d44\u6e90\u8d85\u8fc7 10 \u5f20\u65f6\uff0c\u5fc5\u987b\u5f03\u8fd8\u5230 10 \u5f20\u624d\u80fd\u7ee7\u7eed\u3002\u7ec8\u5c40\u65f6\u5f00\u5fc3\u503c\u6700\u9ad8\u8005\u83b7\u80dc\uff1b\u82e5\u5e76\u5217\uff0c\u5df2\u8d62\u53d6\u53d1\u5c55\u5361\u66f4\u5c11\u8005\u80dc\u3002</p>
          </section>
        </div>
      </article>
    </div>
  `;
}

function renderGameOver() {
  if (!game || game.phase !== 'game_over' || gameOverDismissed) return '';
  const ranking = [...game.players].sort((a, b) => b.happiness - a.happiness || a.ownedCards.length - b.ownedCards.length);
  const winnerNames = game.winners.map((p) => escapeHtml(p.name)).join('、');
  return `
    <div class="game-over-overlay" role="dialog" aria-modal="true" aria-labelledby="gameOverTitle">
      <article class="game-over-card">
        <p class="game-over-kicker">终局结算</p>
        <h2 id="gameOverTitle">游戏结束</h2>
        <p class="game-over-winner">胜者：<strong>${winnerNames}</strong></p>
        <ol class="game-over-ranking">
          ${ranking.map((p, index) => `
            <li class="${game.winners.some((winner) => winner.id === p.id) ? 'winner' : ''}">
              <span class="rank-medal">${index + 1}</span>
              <span class="rank-name">${escapeHtml(p.name)}${isAIPlayer(p) ? '\uff08\u7535\u8111\uff09' : ''}</span>
              <span class="rank-score">${p.happiness} 开心值</span>
              <span class="rank-cards">${p.ownedCards.length} 张发展卡</span>
            </li>
          `).join('')}
        </ol>
        <div class="game-over-actions">
          <button class="primary" id="gameOverResetBtn">重新开始</button>
          <button id="gameOverCloseBtn">查看棋盘</button>
        </div>
      </article>
    </div>
  `;
}

function bindRulesEvents() {
  document.querySelector('#cardCatalogBtn')?.addEventListener('click', () => {
    cardCatalogOpen = true;
    rulesOpen = false;
    render();
  });
  document.querySelector('#rulesBtn')?.addEventListener('click', () => {
    rulesOpen = true;
    cardCatalogOpen = false;
    render();
  });
  document.querySelector('#rulesCloseBtn')?.addEventListener('click', () => {
    rulesOpen = false;
    render();
  });
  document.querySelector('#cardCatalogCloseBtn')?.addEventListener('click', () => {
    cardCatalogOpen = false;
    render();
  });
  document.querySelector('#rulesOverlay')?.addEventListener('click', (event) => {
    if (event.target.id === 'rulesOverlay') {
      rulesOpen = false;
      render();
    }
  });
  document.querySelector('#cardCatalogOverlay')?.addEventListener('click', (event) => {
    if (event.target.id === 'cardCatalogOverlay') {
      cardCatalogOpen = false;
      render();
    }
  });
}

function bindEvents() {
  bindRulesEvents();
  document.querySelector('#saveBtn')?.addEventListener('click', () => {
    save();
    lastError = '已保存到浏览器本地存储。';
    render();
  });
  document.querySelector('#resetBtn')?.addEventListener('click', resetGame);
  document.querySelector('#leaveOnlineBtn')?.addEventListener('click', leaveOnlineRoom);
  document.querySelector('#startOnlineBtn')?.addEventListener('click', startOnlineRoom);
  document.querySelector('#readyOnlineBtn')?.addEventListener('click', (event) => setOnlineReady(event.currentTarget.dataset.ready === 'true'));
  document.querySelectorAll('[data-kick-player]').forEach((btn) => btn.addEventListener('click', () => kickOnlinePlayer(Number(btn.dataset.kickPlayer))));
  document.querySelectorAll('[data-add-ai-seat]').forEach((btn) => btn.addEventListener('click', () => {
    const index = Number(btn.dataset.addAiSeat);
    const level = document.querySelector(`[data-ai-level-seat="${index}"]`)?.value || 'haiku';
    addOnlineAI(index, level);
  }));
  const chatInput = document.querySelector('#chatForm [name="message"]');
  chatInput?.addEventListener('input', () => setCurrentChatDraft(chatInput.value));
  document.querySelector('#chatForm')?.addEventListener('submit', sendChatMessage);
  document.querySelector('#copyRoomBtn')?.addEventListener('click', async () => {
    const text = `${location.origin}${location.pathname} 房间号：${online?.room?.id || online?.roomId || ''}`;
    await navigator.clipboard?.writeText(text).catch(() => {});
    lastError = '已复制房间信息。';
    render();
  });
  document.querySelector('#gameOverResetBtn')?.addEventListener('click', resetGame);
  document.querySelector('#gameOverCloseBtn')?.addEventListener('click', () => {
    gameOverDismissed = true;
    render();
  });
  document.querySelectorAll('[data-toggle-different]').forEach((btn) => btn.addEventListener('click', () => {
    const type = btn.dataset.toggleDifferent;
    if (selectedDifferent.has(type)) selectedDifferent.delete(type);
    else selectedDifferent.add(type);
    render();
  }));
  document.querySelector('[data-action="takeDifferent"]')?.addEventListener('click', () => runAction(
    () => takeDifferent(game, [...selectedDifferent]),
    { type: 'takeDifferent', payload: { types: [...selectedDifferent] } },
  ));
  document.querySelectorAll('[data-toggle-same]').forEach((btn) => btn.addEventListener('click', () => {
    const type = btn.dataset.toggleSame;
    selectedSame = selectedSame === type ? null : type;
    render();
  }));
  document.querySelector('[data-action="takeSame"]')?.addEventListener('click', () => {
    const tokenType = selectedSame;
    runAction(
      () => takeSame(game, tokenType),
      { type: 'takeSame', payload: { tokenType } },
    );
  });
  document.querySelectorAll('[data-reserve]').forEach((btn) => btn.addEventListener('click', () => runAction(
    () => reserveMarketCard(game, Number(btn.dataset.level), btn.dataset.reserve),
    { type: 'reserveMarket', payload: { level: Number(btn.dataset.level), instanceId: btn.dataset.reserve } },
  )));
  document.querySelectorAll('[data-blind-reserve]').forEach((btn) => btn.addEventListener('click', () => runAction(
    () => reserveBlindCard(game, Number(btn.dataset.blindReserve)),
    { type: 'reserveBlind', payload: { level: Number(btn.dataset.blindReserve) } },
  )));
  document.querySelectorAll('[data-buy]').forEach((btn) => btn.addEventListener('click', () => runAction(
    () => showPurchaseOpportunity(buyCard(game, btn.dataset.buy, 0)),
    { type: 'buyCard', payload: { instanceId: btn.dataset.buy, optionIndex: 0 } },
  )));
  document.querySelectorAll('[data-discard]').forEach((btn) => btn.addEventListener('click', () => runAction(
    () => discardToken(game, btn.dataset.discard),
    { type: 'discardToken', payload: { tokenType: btn.dataset.discard } },
  )));
}


function tokenBadge(type, count, small) {
  return `<span class="token ${small ? 'small' : ''}" style="--token-color:${TASK_INFO[type].color}" title="${TASK_INFO[type].name}">${TASK_INFO[type].short}<b>${count || 0}</b></span>`;
}

function phaseText(phase) {
  return {
    player_action: '主动作',
    opportunity_choice: '机遇选择',
    discard_tokens: '弃还资源',
    game_over: '游戏结束',
  }[phase] || phase;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>'"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[ch]));
}

if (online?.roomId) reconnectOnlineSession();
else render();
