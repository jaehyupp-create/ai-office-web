/* AI 비서실 — 프런트엔드
 * - 세션 토큰은 sessionStorage 에만 보관합니다. (localStorage 사용 안 함)
 * - 비밀값 없음: 서버 키는 릴레이의 환경변수에만 있습니다.
 */
(function () {
  'use strict';

  var CFG = window.APP_CONFIG || {};
  var API_BASE = String(CFG.RELAY_API_BASE || '').replace(/\/+$/, '');
  var CLIENT_ID = String(CFG.GOOGLE_CLIENT_ID || '');
  var HAS_API = !!API_BASE && !/YOUR_[A-Z_]+/.test(API_BASE);
  var HAS_CLIENT = !!CLIENT_ID && !/YOUR_GOOGLE_CLIENT_ID/.test(CLIENT_ID);

  var SK = {
    session: 'ai_office.session',
    email: 'ai_office.email',
    target: 'ai_office.target',
    mode: 'ai_office.mode',
    turns: 'ai_office.turns'
  };

  var POLL_REPLIES_MS = 25000;   // 비서실 지시 — 답변 확인 주기
  var POLL_FEED_MS = 28000;      // 에이전트 채팅방 — 피드 동기화 주기(대기 중인 답변이 없을 때)
  var PENDING_FEED_MS = 4000;    // 답변이 오는 중일 때만 앞당겨 확인

  var PEOPLE = {
    me: { name: '나', initial: '나', cls: 'me' },
    pickle: { name: '피클AI', initial: '피', cls: 'pickle' },
    muse: { name: '메타 뮤즈', initial: '뮤', cls: 'muse' }
  };

  var MEETING_RE = /^\s*\[\s*자동\s*회의\s*(\d+)\s*\/\s*(\d+)\s*\]\s*(?:주제\s*[:：]\s*)?/;
  var PREV_RE = /\n\s*이전\s*답변\s*[\(（]/;

  var state = {
    token: sessionStorage.getItem(SK.session) || '',
    email: sessionStorage.getItem(SK.email) || '',
    demo: false,
    tab: 'direct',
    target: sessionStorage.getItem(SK.target) === 'pickle' ? 'pickle' : 'muse',
    mode: sessionStorage.getItem(SK.mode) === 'meeting' ? 'meeting' : 'single',
    turns: ([4, 6, 8].indexOf(parseInt(sessionStorage.getItem(SK.turns), 10)) >= 0)
      ? parseInt(sessionStorage.getItem(SK.turns), 10) : 4,
    tidy: false,
    feed: [],
    feedLoaded: false,
    feedError: '',
    lastFeedAt: 0,
    direct: [],          // 서버에서 받은 답변
    sent: [],            // 이 탭에서 보낸 지시(로컬 표시용)
    nextRepliesAt: 0,
    nextFeedAt: 0,
    clock: null,
    loggingOut: false
  };

  /* ── 작은 도구들 ─────────────────────────────────────────── */
  function $(id) { return document.getElementById(id); }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  function AppError(message, status) {
    this.name = 'AppError';
    this.message = message;
    this.status = status || 0;
  }
  AppError.prototype = Object.create(Error.prototype);

  function toast(message, isError) {
    var t = $('toast');
    t.textContent = message;
    t.className = 'toast' + (isError ? ' err' : '');
    t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.hidden = true; }, 2600);
  }

  function ts(value) {
    if (!value) return 0;
    var s = String(value);
    var t = Date.parse(s);
    if (!isNaN(t)) return t;
    var s2 = s.indexOf('T') >= 0 ? s : s.replace(' ', 'T');
    if (!/(Z|[+-]\d{2}:?\d{2})$/.test(s2)) s2 += 'Z';
    t = Date.parse(s2);
    return isNaN(t) ? 0 : t;
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function hhmm(value) {
    var t = ts(value);
    if (!t) return '';
    var d = new Date(t);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function dayKey(value) {
    var t = ts(value);
    if (!t) return '';
    var d = new Date(t);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function dayLabel(value) {
    var t = ts(value);
    if (!t) return '';
    try {
      return new Date(t).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'short' });
    } catch (e) {
      return dayKey(value);
    }
  }

  function asList(data) {
    if (Array.isArray(data)) return data;
    if (!data || typeof data !== 'object') return [];
    var keys = ['items', 'data', 'replies', 'feed', 'results', 'entries', 'messages'];
    for (var i = 0; i < keys.length; i++) {
      if (Array.isArray(data[keys[i]])) return data[keys[i]];
    }
    return [];
  }

  /* 서버 항목 → 화면 항목 (필드 이름이 조금 달라도 받아들이도록) */
  function norm(raw, index) {
    raw = raw || {};
    function pick() {
      for (var i = 0; i < arguments.length; i++) {
        var k = arguments[i];
        if (raw[k] !== undefined && raw[k] !== null && raw[k] !== '') return raw[k];
      }
      return undefined;
    }
    var maxTurns = parseInt(pick('max_turns', 'maxTurns'), 10);
    var turnIndex = parseInt(pick('turn_index', 'turnIndex'), 10);
    var turnsLeft = parseInt(pick('turns_left', 'turnsLeft'), 10);
    return {
      id: String(pick('id', 'item_id', 'uid') || ('item-' + index)),
      message: String(pick('message', 'text', 'content', 'prompt') || ''),
      source: String(pick('source', 'from', 'channel', 'target') || 'web'),
      status: String(pick('status', 'state') || 'pending'),
      reply: pick('reply', 'answer') === undefined ? '' : String(pick('reply', 'answer')),
      createdAt: String(pick('created_at', 'createdAt', 'created') || ''),
      repliedAt: String(pick('replied_at', 'repliedAt') || ''),
      acked: !!pick('acked', 'ack'),
      meetingId: String(pick('meeting_id', 'meetingId') || ''),
      topic: String(pick('topic') || ''),
      turnIndex: isNaN(turnIndex) ? 1 : turnIndex,
      maxTurns: isNaN(maxTurns) ? 1 : maxTurns,
      turnsLeft: isNaN(turnsLeft) ? 0 : turnsLeft
    };
  }

  /* 회의 머리말 파싱: "[자동 회의 2/4] 주제: ...\n\n이전 답변(...): ..." */
  function parseMeeting(message) {
    var s = String(message || '');
    var m = MEETING_RE.exec(s);
    var turn = null, max = null, rest = s;
    if (m) {
      turn = parseInt(m[1], 10);
      max = parseInt(m[2], 10);
      rest = s.slice(m[0].length);
    }
    var idx = rest.search(PREV_RE);
    if (idx >= 0) rest = rest.slice(0, idx);
    return { turn: turn, max: max, topic: rest.trim() };
  }

  function responderOf(item) {
    return item.source === 'pickle' ? 'pickle' : 'muse';
  }

  /* ── API ─────────────────────────────────────────────────── */
  function api(path, options) {
    options = options || {};
    if (!HAS_API) {
      return Promise.reject(new AppError('릴레이 주소(RELAY_API_BASE)가 아직 설정되지 않았어요. config.js 를 확인해 주세요.', 0));
    }
    var headers = { 'Accept': 'application/json' };
    var init = { method: options.method || 'GET', headers: headers, cache: 'no-store' };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    if (state.token) headers['Authorization'] = 'Bearer ' + state.token;

    return fetch(API_BASE + path, init).then(function (res) {
      if (res.status === 401) {
        if (options.login) throw new AppError('허용되지 않은 계정이에요. 관리자에게 문의해 주세요.', 401);
        handleUnauthorized();
        throw new AppError('세션이 만료됐어요. 다시 로그인해 주세요.', 401);
      }
      return res.text().then(function (text) {
        var data = null;
        if (text) {
          try { data = JSON.parse(text); } catch (e) { data = { raw: text }; }
        }
        if (!res.ok) {
          var msg = (data && (data.detail || data.message || data.error)) || ('요청이 실패했어요 (' + res.status + ')');
          if (typeof msg !== 'string') msg = '요청이 실패했어요 (' + res.status + ')';
          throw new AppError(msg, res.status);
        }
        return data || {};
      });
    }, function () {
      throw new AppError('릴레이 서버에 연결하지 못했어요. 주소·CORS 설정을 확인해 주세요.', 0);
    });
  }

  function handleUnauthorized() {
    if (state.loggingOut) return;
    state.loggingOut = true;
    sessionStorage.removeItem(SK.session);
    sessionStorage.removeItem(SK.email);
    state.token = '';
    state.loggingOut = false;
    stopClock();
    showGate('세션이 만료되어 로그아웃했어요. 다시 로그인해 주세요.');
  }

  /* ── 로그인 게이트 ───────────────────────────────────────── */
  function configNoticeHtml() {
    var lines = [];
    if (!HAS_CLIENT) {
      lines.push('<b>GOOGLE_CLIENT_ID</b> 가 아직 비어 있어요. <code>config.js</code> 의 값을 바꾸면 Google 로그인 버튼이 나타납니다.');
    }
    if (!HAS_API) {
      lines.push('<b>RELAY_API_BASE</b> 도 아직 예시 주소예요. <code>config.js</code> 에 Render 주소를 넣어 주세요.');
    }
    if (!lines.length) return '';
    return lines.join('<br>') + '<br><span style="opacity:.8">지금은 아래 <b>데모 미리보기</b>로 화면을 확인할 수 있어요.</span>';
  }

  function showGate(message) {
    $('app').hidden = true;
    $('gate').hidden = false;
    var box = $('configNotice');
    var extra = message ? '<div style="margin-bottom:8px">' + message + '</div>' : '';
    var html = extra + configNoticeHtml();
    if (html) { box.innerHTML = html; box.hidden = false; } else { box.hidden = true; }
    if (!HAS_CLIENT) {
      var slot = $('gsiButton');
      if (slot) slot.textContent = '';
    }
  }

  function loadGis(done, fail) {
    if (window.google && window.google.accounts && window.google.accounts.id) return done();
    var s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.defer = true;
    s.onload = done;
    s.onerror = fail;
    document.head.appendChild(s);
  }

  function initGate() {
    if (!HAS_CLIENT) return;
    loadGis(function () {
      try {
        window.google.accounts.id.initialize({
          client_id: CLIENT_ID,
          callback: onCredential,
          auto_select: false,
          cancel_on_tap_outside: true,
          ux_mode: 'popup'
        });
        window.google.accounts.id.renderButton($('gsiButton'), {
          type: 'standard',
          theme: 'outline',
          size: 'large',
          shape: 'pill',
          text: 'signin_with',
          locale: 'ko',
          logo_alignment: 'left',
          width: 300
        });
      } catch (e) {
        toast('Google 로그인 초기화에 실패했어요: ' + e.message, true);
      }
    }, function () {
      toast('Google 로그인 스크립트를 불러오지 못했어요. 네트워크를 확인해 주세요.', true);
    });
  }

  function onCredential(response) {
    if (!response || !response.credential) return;
    $('gateBusy').hidden = false;
    $('gsiButton').style.opacity = '.5';
    api('/api/auth/google', { method: 'POST', body: { id_token: response.credential }, login: true })
      .then(function (data) {
        var token = data.session_token || data.access_token || data.token || (data.session && (data.session.token || data.session.session_token));
        if (!token) throw new AppError('서버가 세션 토큰을 주지 않았어요.', 0);
        var email = data.email || data.user_email || (data.user && data.user.email) || '';
        sessionStorage.setItem(SK.session, token);
        if (email) sessionStorage.setItem(SK.email, email);
        state.token = token;
        state.email = email;
        enterApp(false);
      })
      .catch(function (err) {
        toast(err.message || '로그인에 실패했어요.', true);
      })
      .then(function () {
        $('gateBusy').hidden = true;
        $('gsiButton').style.opacity = '';
      });
  }

  function logout() {
    sessionStorage.removeItem(SK.session);
    sessionStorage.removeItem(SK.email);
    state.token = '';
    state.email = '';
    state.feed = [];
    state.direct = [];
    state.sent = [];
    state.feedLoaded = false;
    stopClock();
    if (window.google && window.google.accounts && window.google.accounts.id && window.google.accounts.id.disableAutoSelect) {
      try { window.google.accounts.id.disableAutoSelect(); } catch (e) {}
    }
    showGate('');
    initGate();
  }

  /* ── 앱 진입 / 탭 ────────────────────────────────────────── */
  function enterApp(isDemo) {
    state.demo = !!isDemo;
    $('gate').hidden = true;
    $('app').hidden = false;
    $('demoBanner').hidden = !state.demo;
    $('whoEmail').textContent = state.demo ? '데모 모드' : (state.email || '로그인됨');
    $('whoEmail').title = $('whoEmail').textContent;

    syncPrefs();
    applyMode();
    renderDirect();

    if (state.demo) {
      state.feed = demoItems();
      state.feedLoaded = true;
      renderRoom();
    } else {
      state.feed = [];
      state.feedLoaded = false;
      renderRoom();
    }
    switchTab(state.tab || 'direct', true);
    startClock();
  }

  function switchTab(tab, silent) {
    state.tab = tab;
    var tabs = document.querySelectorAll('.tab');
    for (var i = 0; i < tabs.length; i++) {
      var b = tabs[i];
      var on = b.getAttribute('data-tab') === tab;
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    }
    $('panel-direct').hidden = tab !== 'direct';
    $('panel-room').hidden = tab !== 'room';

    if (tab === 'room') {
      if (!state.feedLoaded || Date.now() - state.lastFeedAt > 3000) loadFeed(silent);
      var chat = $('roomFeed');
      chat.scrollTop = chat.scrollHeight;
    } else if (!silent) {
      // 탭으로 돌아오면 답변을 바로 한 번 확인
      state.nextRepliesAt = Date.now() + 400;
    }
  }

  /* ── 시계(폴링) ──────────────────────────────────────────── */
  function startClock() {
    stopClock();
    var now = Date.now();
    state.nextRepliesAt = now + POLL_REPLIES_MS;
    state.nextFeedAt = now + POLL_FEED_MS;
    if (state.tab === 'direct' && !state.demo) pollReplies();
    if (state.tab === 'room') loadFeed(true);
    state.clock = setInterval(tick, 1000);
    updatePollLabels();
  }

  function stopClock() {
    if (state.clock) { clearInterval(state.clock); state.clock = null; }
  }

  function tick() {
    if (!state.token && !state.demo) { stopClock(); return; }
    var now = Date.now();
    if (document.hidden) {
      // 화면이 꺼져 있으면 요청하지 않고, 다시 볼 때 바로 확인
      state.nextRepliesAt = Math.max(state.nextRepliesAt, now + 2000);
      state.nextFeedAt = Math.max(state.nextFeedAt, now + 2000);
      return;
    }
    if (state.tab === 'direct' && now >= state.nextRepliesAt) pollReplies();
    if (state.tab === 'room' && now >= state.nextFeedAt) loadFeed(true);
    updatePollLabels();
  }

  function updatePollLabels() {
    var now = Date.now();
    var r = Math.max(0, Math.ceil((state.nextRepliesAt - now) / 1000));
    var poll = $('directPoll');
    if (state.demo) poll.textContent = '데모 · 자동 응답';
    else if (r > 0) poll.textContent = '25초마다 확인 · 다음 ' + r + '초';
    else poll.textContent = '답변 확인 중…';

    var f = Math.max(0, Math.ceil((state.nextFeedAt - now) / 1000));
    var sync = $('roomSync');
    if (state.demo) sync.textContent = '데모 · 실제 서버에 연결되지 않음';
    else if (state.feedError) sync.textContent = '동기화 실패 · 잠시 후 재시도';
    else if (hasPending(state.feed)) sync.textContent = '답변 오는 중 · 다음 ' + f + '초';
    else sync.textContent = '28초마다 동기화 · 다음 ' + f + '초';
  }

  /* ── 탭1 : 비서실 지시 ───────────────────────────────────── */
  function pollReplies() {
    state.nextRepliesAt = Date.now() + POLL_REPLIES_MS;
    if (state.demo) { renderDirect(); return; }
    api('/api/muse-chat/replies?unacked_only=true')
      .then(function (data) {
        var list = asList(data).map(norm).filter(function (it) { return it.acked !== true; });
        if (!list.length) return;
        var fresh = [];
        list.forEach(function (item) {
          var known = state.direct.some(function (d) { return d.id === item.id; });
          if (!known) { state.direct.push(item); fresh.push(item); }
        });
        list.forEach(function (item) {
          state.sent.forEach(function (s) {
            if (!s.answered && (s.message === item.message || s.target === responderOf(item))) {
              if (s.message === item.message) s.answered = true;
            }
          });
        });
        renderDirect();
        if (fresh.length) {
          toast(fresh.length + '건의 답변이 도착했어요');
          ackReplies(fresh.map(function (it) { return it.id; }));
        } else {
          ackReplies(list.map(function (it) { return it.id; })); // 화면에 이미 있던 미확인분 정리
        }
      })
      .catch(function (err) {
        if (err.status === 401) return;
        $('directPoll').textContent = '확인 실패 · 25초 후 재시도';
      });
  }

  function ackReplies(ids) {
    if (!ids || !ids.length || state.demo) return;
    api('/api/muse-chat/ack', { method: 'POST', body: { ids: ids } })
      .then(function () {
        state.direct.forEach(function (d) {
          if (ids.indexOf(d.id) >= 0) d.acked = true;
        });
        renderDirect();
      })
      .catch(function () { /* 다음 폴링에서 다시 시도 */ });
  }

  function renderDirect() {
    var list = $('directList');
    list.textContent = '';

    var rows = [];
    state.direct.forEach(function (d) {
      rows.push({ kind: 'reply', at: d.repliedAt || d.createdAt, item: d });
    });
    state.sent.forEach(function (s) {
      if (!s.answered) rows.push({ kind: 'wait', at: s.at, item: s });
    });
    rows.sort(function (a, b) { return ts(b.at) - ts(a.at); });

    var empty = $('directEmpty');
    empty.hidden = rows.length > 0;
    if (!rows.length) return;

    rows.forEach(function (row) {
      var who = row.kind === 'reply' ? responderOf(row.item) : row.item.target;
      var person = PEOPLE[who === 'pickle' ? 'pickle' : 'muse'];

      var li = el('li', 'feed-item');
      var top = el('div', 'fi-top');
      top.appendChild(el('span', 'fi-who ' + (who === 'pickle' ? 'pickle' : 'muse'), person.name));
      if (row.kind === 'wait') {
        top.appendChild(el('span', 'fi-state', '답변 대기 중'));
      } else {
        top.appendChild(el('span', 'fi-state', row.item.acked ? '확인 완료' : '도착'));
      }
      var time = hhmm(row.at);
      if (time) top.appendChild(el('span', 'fi-time', time));
      li.appendChild(top);

      if (row.item.message) li.appendChild(el('p', 'fi-quote', row.item.message));

      if (row.kind === 'reply') {
        li.appendChild(el('p', 'fi-msg', row.item.reply || '(빈 답변)'));
      } else {
        var wait = el('span', 'fi-wait');
        wait.appendChild(el('span', 'dot wait'));
        wait.appendChild(el('span', null, '25초마다 확인하고 있어요'));
        li.appendChild(wait);
      }
      list.appendChild(li);
    });
  }

  function sendDirect() {
    var input = $('directInput');
    var text = input.value.trim();
    if (!text) { input.focus(); return; }
    var target = state.target;
    var btn = $('directSend');

    if (state.demo) {
      pushSent(text, target);
      input.value = '';
      renderDirect();
      setTimeout(function () {
        state.direct.push({
          id: 'demo-r-' + Date.now(),
          message: text,
          source: target === 'pickle' ? 'pickle' : 'web',
          status: 'done',
          reply: demoReply(text, target),
          createdAt: new Date().toISOString(),
          repliedAt: new Date().toISOString(),
          acked: true,
          meetingId: '',
          topic: '',
          turnIndex: 1,
          maxTurns: 1
        });
        state.sent.forEach(function (s) { if (s.message === text) s.answered = true; });
        renderDirect();
      }, 2200);
      return;
    }

    btn.disabled = true;
    api('/api/muse-chat/send', { method: 'POST', body: { message: text, target: target, meeting_turns: 1 } })
      .then(function () {
        pushSent(text, target);
        input.value = '';
        resize(input);
        renderDirect();
        state.nextRepliesAt = Date.now() + 1500;
        toast((target === 'pickle' ? '피클 AI' : '메타 뮤즈') + '에게 지시를 보냈어요');
      })
      .catch(function (err) {
        if (err.status !== 401) toast(err.message, true);
      })
      .then(function () { btn.disabled = false; });
  }

  function pushSent(text, target) {
    state.sent.unshift({ id: 'sent-' + Date.now(), message: text, target: target, at: new Date().toISOString(), answered: false });
    if (state.sent.length > 30) state.sent.length = 30;
  }

  /* ── 탭2 : 에이전트 채팅방 ───────────────────────────────── */
  function loadFeed(silent) {
    state.nextFeedAt = Date.now() + POLL_FEED_MS;
    if (state.demo) { renderRoom(); return; }
    api('/api/agent-chat/feed')
      .then(function (data) {
        var list = asList(data).map(norm);
        list.sort(function (a, b) {
          var d = ts(a.createdAt) - ts(b.createdAt);
          return d !== 0 ? d : a.turnIndex - b.turnIndex;
        });
        state.feed = list;
        state.feedLoaded = true;
        state.feedError = '';
        state.lastFeedAt = Date.now();
        state.nextFeedAt = Date.now() + (hasPending(list) ? PENDING_FEED_MS : POLL_FEED_MS);
        renderRoom();
        updatePollLabels();
      })
      .catch(function (err) {
        if (err.status === 401) return;
        state.feedError = err.message || '동기화 실패';
        if (!silent) toast(state.feedError, true);
        renderStatus();
        updatePollLabels();
      });
  }

  function buildRoomView(items) {
    var out = [];
    items.forEach(function (it) {
      var meeting = it.maxTurns >= 2;
      var who = responderOf(it);
      var at = it.createdAt;

      if (meeting && it.turnIndex >= 2) {
        out.push({ kind: 'relay', id: it.id, at: at, who: who, turn: it.turnIndex, max: it.maxTurns });
      } else if (meeting) {
        var parsed = parseMeeting(it.message);
        out.push({
          kind: 'topic', id: it.id, at: at,
          turn: it.turnIndex, max: it.maxTurns,
          topic: parsed.topic || it.topic || it.message
        });
      } else {
        out.push({ kind: 'user', id: it.id, at: at, text: it.message, who: who });
      }

      if (it.status === 'pending' || (!it.reply && it.status !== 'done')) {
        out.push({ kind: 'typing', id: it.id + '-typing', at: it.repliedAt || it.createdAt, who: who, meeting: meeting ? { turn: it.turnIndex, max: it.maxTurns } : null });
      } else if (it.reply) {
        out.push({
          kind: 'agent', id: it.id + '-reply', at: it.repliedAt || it.createdAt, who: who, text: it.reply,
          meeting: meeting ? { turn: it.turnIndex, max: it.maxTurns } : null
        });
      }
    });
    return out;
  }

  function isNearBottom(node) {
    return node.scrollHeight - node.scrollTop - node.clientHeight < 80;
  }

  function renderRoom() {
    var chat = $('roomFeed');
    var stick = isNearBottom(chat) || !state.feedLoaded;
    chat.textContent = '';

    if (!state.feedLoaded) {
      chat.appendChild(el('div', 'chat-empty', '대화를 불러오는 중…'));
      renderStatus();
      return;
    }

    var view = buildRoomView(state.feed);
    if (!view.length) {
      var empty = el('div', 'chat-empty');
      empty.innerHTML = '<b>아직 대화가 없어요.</b><br>아래에서 1회 질문을 보내거나<br>자동 회의를 켜고 주제를 던져 보세요.';
      chat.appendChild(empty);
      renderStatus();
      return;
    }

    var lastDay = '';
    view.forEach(function (e) {
      if (e.kind === 'relay' && state.tidy) return;
      var key = dayKey(e.at);
      if (key && key !== lastDay) {
        lastDay = key;
        chat.appendChild(el('div', 'day-line', dayLabel(e.at)));
      }
      chat.appendChild(nodeFor(e));
    });

    if (stick) chat.scrollTop = chat.scrollHeight;
    renderStatus();
  }

  function nodeFor(e) {
    if (e.kind === 'relay') {
      var line = el('div', 'relay-line');
      var pill = el('span', 'relay-pill' + (e.who === 'pickle' ? ' pickle' : ''));
      pill.appendChild(el('span', 'r-turn', '회의 ' + e.turn + '/' + e.max));
      pill.appendChild(document.createTextNode(' · ' + PEOPLE[e.who].name + '에게 전달 중'));
      line.appendChild(pill);
      return line;
    }

    if (e.kind === 'topic') {
      var card = el('div', 'topic-card');
      var head = el('div', 'topic-head');
      head.appendChild(el('span', 'badge-meet', '자동 회의 ' + e.turn + '/' + e.max));
      head.appendChild(el('span', 'topic-label', '회의 주제'));
      card.appendChild(head);
      card.appendChild(el('p', 'topic-text', e.topic));
      return card;
    }

    if (e.kind === 'user') {
      var right = el('div', 'msg right');
      var bodyR = el('div', 'msg-body');
      var metaR = el('div', 'msg-meta');
      if (e.who) metaR.appendChild(el('span', 'msg-tag', '→ ' + PEOPLE[e.who].name));
      metaR.appendChild(el('span', 'msg-name', PEOPLE.me.name));
      var t = hhmm(e.at);
      if (t) metaR.appendChild(el('span', 'msg-time', t));
      bodyR.appendChild(metaR);
      bodyR.appendChild(el('div', 'bubble me', e.text));
      right.appendChild(bodyR);
      right.appendChild(el('div', 'avatar me', PEOPLE.me.initial));
      return right;
    }

    // agent / typing : 왼쪽
    var left = el('div', 'msg left');
    var person = PEOPLE[e.who];
    left.appendChild(el('div', 'avatar ' + person.cls, person.initial));
    var body = el('div', 'msg-body');
    var meta = el('div', 'msg-meta');
    meta.appendChild(el('span', 'msg-name ' + person.cls, person.name));
    if (e.meeting) meta.appendChild(el('span', 'msg-tag', '회의 ' + e.meeting.turn + '/' + e.meeting.max));
    var time = hhmm(e.at);
    if (time) meta.appendChild(el('span', 'msg-time', time));
    body.appendChild(meta);

    if (e.kind === 'typing') {
      var typing = el('div', 'bubble ' + person.cls + ' typing');
      typing.appendChild(el('i'));
      typing.appendChild(el('i'));
      typing.appendChild(el('i'));
      body.appendChild(typing);
    } else {
      body.appendChild(el('div', 'bubble ' + person.cls, e.text));
    }
    left.appendChild(body);
    return left;
  }

  function hasPending(list) {
    return (list || []).some(function (it) { return it.status !== 'done' && !it.reply; });
  }

  function renderStatus() {
    var pending = state.feed.filter(function (it) { return it.status !== 'done' && !it.reply; }).length;
    var dot = $('statusDot');
    var text = $('roomStatus');
    if (state.feedError) {
      dot.className = 'dot';
      text.textContent = '연결이 잠시 끊겼어요 · 28초 후 다시 시도';
    } else if (pending > 0) {
      dot.className = 'dot wait';
      text.textContent = '다음 답변을 기다려요';
    } else if (!state.feedLoaded) {
      dot.className = 'dot';
      text.textContent = '대화를 불러오는 중…';
    } else {
      dot.className = 'dot live';
      text.textContent = state.demo ? '데모 대화 · 다음 답변을 기다려요' : '대기 중인 답변이 없어요';
    }
    $('roomCount').textContent = state.feedLoaded ? '대화 ' + state.feed.length + '개' : '';
  }

  function sendRoom() {
    var input = $('roomInput');
    var text = input.value.trim();
    if (!text) { input.focus(); return; }
    var meetingTurns = state.mode === 'meeting' ? state.turns : 1;
    var btn = $('roomSend');

    if (state.demo) {
      demoRoomSend(text, meetingTurns);
      input.value = '';
      resize(input);
      return;
    }

    btn.disabled = true;
    api('/api/muse-chat/send', { method: 'POST', body: { message: text, target: 'muse', meeting_turns: meetingTurns } })
      .then(function () {
        input.value = '';
        resize(input);
        state.nextFeedAt = Date.now() + 1200;
        toast(meetingTurns >= 2 ? ('자동 회의 ' + meetingTurns + '턴을 시작했어요') : '메타 뮤즈에게 질문을 보냈어요');
      })
      .catch(function (err) {
        if (err.status !== 401) toast(err.message, true);
      })
      .then(function () { btn.disabled = false; });
  }

  /* 데모: 보낸 메시지를 흉내 내어 답변까지 보여 줌 */
  function demoRoomSend(text, turns) {
    var now = new Date().toISOString();
    var meeting = turns >= 2;
    var first = {
      id: 'demo-live-' + Date.now(),
      message: meeting ? ('[자동 회의 1/' + turns + '] 주제: ' + text) : text,
      source: meeting ? 'agent-room' : 'web',
      status: 'pending',
      reply: '',
      createdAt: now,
      repliedAt: '',
      acked: false,
      meetingId: meeting ? 'demo-live-m' : '',
      topic: text,
      turnIndex: 1,
      maxTurns: turns,
      turnsLeft: Math.max(0, turns - 1)
    };
    state.feed.push(first);
    state.feedLoaded = true;
    renderRoom();

    setTimeout(function () {
      first.status = 'done';
      first.reply = demoReply(text, 'muse');
      first.repliedAt = new Date().toISOString();
      if (meeting && turns > 1) {
        state.feed.push({
          id: 'demo-live-' + (Date.now() + 1),
          message: '[자동 회의 2/' + turns + '] 주제: ' + text + '\n\n이전 답변(메타 뮤즈): ' + first.reply,
          source: 'pickle',
          status: 'done',
          reply: demoReply(text, 'pickle'),
          createdAt: new Date(Date.now() + 500).toISOString(),
          repliedAt: new Date(Date.now() + 2500).toISOString(),
          acked: false,
          meetingId: first.meetingId,
          topic: text,
          turnIndex: 2,
          maxTurns: turns,
          turnsLeft: Math.max(0, turns - 2)
        });
      }
      renderRoom();
    }, 2400);
  }

  function demoReply(text, who) {
    var topic = String(text || '').slice(0, 40);
    if (who === 'pickle') {
      return '확인했어요. "' + topic + '" 건은 제가 자료부터 모아서 정리해 둘게요. 필요한 계정·파일만 알려 주시면 바로 착수합니다.';
    }
    return '좋아요. "' + topic + '" 는 이렇게 나눠서 진행할게요.\n1) 지금 바로 할 수 있는 것 2개 정리\n2) 확인이 필요한 항목은 질문으로 남기기\n3) 다음 회의에서 결과 공유';
  }

  function demoItems() {
    var now = Date.now();
    function at(min) { return new Date(now - min * 60000).toISOString(); }
    var topic = '12월 광고 단가 인상안, 어디까지 올릴까';
    return [
      {
        id: 'demo-1',
        message: '[자동 회의 1/4] 주제: ' + topic,
        source: 'agent-room', status: 'done',
        reply: '지난 3개월 CPM이 18% 올랐으니 리빙은 12%, 재테크는 8% 인상이 무리 없어 보여요. 브랜드 5곳에 역제안으로 먼저 던져볼게요.',
        createdAt: at(46), repliedAt: at(44), acked: true,
        meetingId: 'demo-m1', topic: topic, turnIndex: 1, maxTurns: 4, turnsLeft: 3
      },
      {
        id: 'demo-2',
        message: '[자동 회의 2/4] 주제: ' + topic + '\n\n이전 답변(메타 뮤즈): 지난 3개월 CPM이 18% 올랐으니 리빙은 12%, 재테크는 8% 인상이 무리 없어 보여요.',
        source: 'pickle', status: 'done',
        reply: '동의해요. 다만 인상은 12월 1일 발송분부터 적용한다고 명시하고, 기존 계약 3건은 만기까지 유지하는 조건을 붙이는 게 안전합니다.',
        createdAt: at(42), repliedAt: at(40), acked: true,
        meetingId: 'demo-m1', topic: topic, turnIndex: 2, maxTurns: 4, turnsLeft: 2
      },
      {
        id: 'demo-3',
        message: '[자동 회의 3/4] 주제: ' + topic + '\n\n이전 답변(피클AI): 동의해요. 다만 인상은 12월 1일 발송분부터 적용한다고 명시하고…',
        source: 'agent-room', status: 'done',
        reply: '그럼 역제안 메일 초안을 만들어 둘게요. 브랜드별 지난 3개월 성과 숫자를 붙여서 근거가 보이게 하겠습니다.',
        createdAt: at(38), repliedAt: at(36), acked: true,
        meetingId: 'demo-m1', topic: topic, turnIndex: 3, maxTurns: 4, turnsLeft: 1
      },
      {
        id: 'demo-4',
        message: '[자동 회의 4/4] 주제: ' + topic + '\n\n이전 답변(메타 뮤즈): 그럼 역제안 메일 초안을 만들어 둘게요…',
        source: 'pickle', status: 'done',
        reply: '초안 받으면 제가 발송 전에 수치·오탈자 검수하고, 회신 오면 캘린더에 후속 일정까지 잡아 둘게요. 회의 마무리합니다.',
        createdAt: at(34), repliedAt: at(32), acked: true,
        meetingId: 'demo-m1', topic: topic, turnIndex: 4, maxTurns: 4, turnsLeft: 0
      },
      {
        id: 'demo-5',
        message: '우도 펜션 매각 후보 메일 초안, 문장 좀 다듬어 줘',
        source: 'pickle', status: 'done',
        reply: '다듬었어요. 첫 문단은 매각 의사 대신 "운영 방향 재검토"로 완곡하게, 마지막엔 회신 기한을 2주로 적었습니다.',
        createdAt: at(18), repliedAt: at(17), acked: true,
        meetingId: '', topic: '', turnIndex: 1, maxTurns: 1, turnsLeft: 0
      },
      {
        id: 'demo-6',
        message: '이번 주 금요일 오후 브리핑 시간 비워 줘',
        source: 'web', status: 'pending', reply: '',
        createdAt: at(3), repliedAt: '', acked: false,
        meetingId: '', topic: '', turnIndex: 1, maxTurns: 1, turnsLeft: 0
      }
    ];
  }

  /* ── 모드 · 대상 컨트롤 ──────────────────────────────────── */
  function syncPrefs() {
    sessionStorage.setItem(SK.target, state.target);
    sessionStorage.setItem(SK.mode, state.mode);
    sessionStorage.setItem(SK.turns, String(state.turns));
  }

  function applyMode() {
    // 대상
    var segs = document.querySelectorAll('#targetSeg .seg');
    for (var i = 0; i < segs.length; i++) {
      var on = segs[i].getAttribute('data-target') === state.target;
      segs[i].classList.toggle('is-active', on);
      segs[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    var targetName = state.target === 'pickle' ? '피클 AI' : '메타 뮤즈';
    $('directInput').placeholder = targetName + '에게 한 번 물어보세요';
    $('directHint').textContent = targetName + '가 답하면 25초 안에 확인해요';

    // 모드
    var modes = document.querySelectorAll('#modeSeg .seg');
    for (var j = 0; j < modes.length; j++) {
      var mOn = modes[j].getAttribute('data-mode') === state.mode;
      modes[j].classList.toggle('is-active', mOn);
      modes[j].setAttribute('aria-pressed', mOn ? 'true' : 'false');
    }
    var meeting = state.mode === 'meeting';
    $('turnPills').hidden = !meeting;

    var pills = document.querySelectorAll('#turnPills .pill');
    for (var k = 0; k < pills.length; k++) {
      var pOn = parseInt(pills[k].getAttribute('data-turns'), 10) === state.turns;
      pills[k].classList.toggle('is-active', pOn);
      pills[k].setAttribute('aria-pressed', pOn ? 'true' : 'false');
    }

    var n = state.turns;
    if (meeting) {
      var order = n === 4 ? ' (뮤즈 → 피클 → 뮤즈 → 피클)' : ' (뮤즈부터 번갈아)';
      $('roomHint').textContent = '자동 회의 ' + n + '턴 — 메타 뮤즈와 피클AI가 ' + n + '번 주고받아요' + order;
      $('roomInput').placeholder = '회의 주제를 입력하세요 (자동 회의 ' + n + '턴)';
    } else {
      $('roomHint').textContent = '메타 뮤즈에게 한 번 물어봐요. 답변이 오면 말풍선으로 보여 드려요.';
      $('roomInput').placeholder = '메타 뮤즈에게 한 번 질문하기';
    }
    updateTidy();
  }

  function updateTidy() {
    var t = $('tidyBtn'), r = $('restoreBtn');
    t.classList.toggle('is-active', state.tidy);
    t.setAttribute('aria-pressed', state.tidy ? 'true' : 'false');
    t.disabled = false;
    r.classList.remove('is-active');
    r.setAttribute('aria-pressed', 'false');
    r.disabled = !state.tidy;
  }

  /* ── 입력창 크기 ─────────────────────────────────────────── */
  function resize(ta) {
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 160) + 'px';
  }

  /* ── 이벤트 연결 ─────────────────────────────────────────── */
  function bind() {
    var tabs = document.querySelectorAll('.tab');
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].addEventListener('click', function () { switchTab(this.getAttribute('data-tab')); });
    }

    $('targetSeg').addEventListener('click', function (ev) {
      var b = ev.target.closest('.seg');
      if (!b || !b.getAttribute('data-target')) return;
      state.target = b.getAttribute('data-target');
      syncPrefs();
      applyMode();
    });

    $('modeSeg').addEventListener('click', function (ev) {
      var b = ev.target.closest('.seg');
      if (!b || !b.getAttribute('data-mode')) return;
      state.mode = b.getAttribute('data-mode');
      syncPrefs();
      applyMode();
    });

    $('turnPills').addEventListener('click', function (ev) {
      var b = ev.target.closest('.pill');
      if (!b) return;
      var n = parseInt(b.getAttribute('data-turns'), 10);
      if (n === 4 || n === 6 || n === 8) {
        state.turns = n;
        syncPrefs();
        applyMode();
      }
    });

    $('directSend').addEventListener('click', sendDirect);
    $('roomSend').addEventListener('click', sendRoom);

    ['directInput', 'roomInput'].forEach(function (id) {
      var ta = $(id);
      ta.addEventListener('input', function () { resize(ta); });
      ta.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
          ev.preventDefault();
          if (id === 'directInput') sendDirect(); else sendRoom();
        }
      });
    });

    $('tidyBtn').addEventListener('click', function () {
      state.tidy = true;
      updateTidy();
      renderRoom();
      toast('중계 배지를 접었어요 (화면에서만, 서버 데이터는 그대로)');
    });
    $('restoreBtn').addEventListener('click', function () {
      state.tidy = false;
      updateTidy();
      renderRoom();
    });

    $('logoutBtn').addEventListener('click', logout);

    $('demoBtn').addEventListener('click', function () {
      state.tab = 'direct';
      enterApp(true);
      switchTab('direct', true);
    });
    $('demoExit').addEventListener('click', function () {
      state.demo = false;
      state.feed = [];
      state.feedLoaded = false;
      state.sent = [];
      state.direct = [];
      stopClock();
      if (state.token) { enterApp(false); } else { showGate(''); initGate(); }
    });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) return;
      if (state.demo || state.token) {
        if (state.tab === 'direct') state.nextRepliesAt = Date.now() + 400;
        if (state.tab === 'room') state.nextFeedAt = Date.now() + 400;
      }
    });

    window.addEventListener('online', function () {
      if (state.tab === 'room' && (state.token || state.demo)) loadFeed(true);
    });
  }

  /* ── 시작 ────────────────────────────────────────────────── */
  function boot() {
    bind();
    renderDirect();
    renderStatus();
    if (state.token) {
      enterApp(false);
    } else {
      showGate('');
      initGate();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
