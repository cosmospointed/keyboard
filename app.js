/* ==========================================================================
   app.js — 화면 동작 (채팅 · 편지 · 설정). 저장·암호화·AI 실행은 core.js 의 Core 로만.
   콘솔에 대화 내용·토큰·열쇠를 찍지 않는다.
   ========================================================================== */
(function () {
    'use strict';

    var CHAT = 'data/chat.json', CONFIG = 'data/config.json';
    var DEF_NAME = { ai: '', user: '버디' };
    var OOC_RE = /\*\s*OOC\s*[:：][\s\S]*?\*/gi;
    var PHOTO_RE = /^\(\s*사진\s*[:：]\s*([^()]+?)\s*\)$/;
    var WEEK = '일월화수목금토';
    var PAGE = 200;

    var $ = function (id) { return document.getElementById(id); };
    function fallback() { return { chat: [], letters: {}, memory: { summary: '', upto: '' } }; }

    var cfg = {}, cfgExists = false, store = fallback();
    var shown = PAGE;
    var saving = 0, running = false, again = false, timer = null, failed = false;
    var pendingIds = {};
    var known = {}, primed = false;   // 새로 나타난 말풍선에만 움직임 주기        // 저장 중인 내 메시지 (다시 읽어도 사라지지 않게)

    // ---------------------------------------------------------------- 도구
    function stamp(d) {
        d = d || new Date();
        var p = function (n) { return String(Math.abs(n)).padStart(2, '0'); }, o = -d.getTimezoneOffset();
        return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds())
            + (o >= 0 ? '+' : '-') + p(Math.trunc(o / 60)) + ':' + p(o % 60);
    }
    function uid(pre) { return pre + Date.now().toString(16) + Math.random().toString(16).slice(2, 6); }
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }
    function linkify(s) {
        return esc(s).replace(/(https?:\/\/[^\s<>"']+)/g, function (u) {
            return '<a href="' + u + '" target="_blank" rel="noopener noreferrer nofollow">' + u + '</a>';
        });
    }
    function stripOOC(t) { return String(t || '').replace(OOC_RE, '').replace(/[ \t]{2,}/g, ' ').trim(); }
    function hasOOC(t) { OOC_RE.lastIndex = 0; var r = OOC_RE.test(String(t || '')); OOC_RE.lastIndex = 0; return r; }
    function dayOf(at) { return String(at).slice(0, 10); }
    function dayLabel(day) {
        var p = day.split('-').map(Number), d = new Date(p[0], p[1] - 1, p[2]);
        return p[0] + '년 ' + p[1] + '월 ' + p[2] + '일 ' + WEEK[d.getDay()] + '요일';
    }
    function timeLabel(at) {
        var h = Number(String(at).slice(11, 13)), m = String(at).slice(14, 16);
        return (h < 12 ? '오전 ' : '오후 ') + (h % 12 || 12) + ':' + m;
    }
    function letterDay() {            // 새벽 5시 전은 어제 (ai.py letter_day 와 같은 규칙)
        return dayOf(stamp(new Date(Date.now() - 5 * 3600 * 1000)));
    }
    function name(k) { return (k === 'ai' ? cfg.ai_name || DEF_NAME.ai : cfg.user_name || DEF_NAME.user); }
    function num(v, d) { var n = Number(v); return isFinite(n) && v !== '' && v != null ? n : d; }
    function autoGrow(el, max) {
        el.style.height = 'auto';
        el.style.height = Math.min(el.scrollHeight, max || 9999) + 'px';
    }
    function isPC() { return window.matchMedia('(hover: hover) and (pointer: fine)').matches; }

    var toastT = null;
    function toast(msg, ms) {
        var t = $('toast'); t.textContent = msg; t.hidden = false;
        clearTimeout(toastT); toastT = setTimeout(function () { t.hidden = true; }, ms || 2000);
    }
    function errMsg(e) {
        if (!e) return '문제가 생겼어요.';
        if (e.code === 'notoken') return 'GitHub 토큰을 넣어 주세요 (설정 → 이 기기).';
        if (e.code === 'nokey') return '이 기기에 열쇠가 없어요 (설정 → 이 기기).';
        if (e.code === 'badkey') return '열쇠가 맞지 않아요 (설정 → 이 기기).';
        if (e.status === 401 || e.status === 403 || e.status === 404) return '토큰 권한(Contents·Actions 읽기/쓰기)을 확인해 주세요.';
        return e.message || '문제가 생겼어요.';
    }
    function copy(text) {
        var done = function () { toast('복사했어요'); };
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text); done(); });
        } else { fallbackCopy(text); done(); }
    }
    function fallbackCopy(text) {
        var ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select(); try { document.execCommand('copy'); } catch (e) {} ta.remove();
    }

    // ---------------------------------------------------------------- 모달 · 메뉴
    function modal(opts) {      // { title, text, input, value, ok, cancel, danger } → Promise(값 | true | null)
        return new Promise(function (resolve) {
            var box = $('modal-box');
            box.innerHTML = (opts.title ? '<h3>' + esc(opts.title) + '</h3>' : '') + (opts.text ? '<p>' + esc(opts.text) + '</p>' : '')
                + (opts.input ? '<textarea id="modal-input"></textarea>' : '')
                + '<div class="btns"><button class="btn" data-a="no">' + esc(opts.cancel || '취소') + '</button>'
                + '<button class="btn ' + (opts.danger ? 'danger' : 'primary') + '" data-a="ok">' + esc(opts.ok || '확인') + '</button></div>';
            var inp = $('modal-input');
            if (inp) { inp.placeholder = opts.placeholder || ''; inp.value = opts.value || ''; setTimeout(function () { autoGrow(inp, window.innerHeight * .5); inp.focus(); }, 30); inp.oninput = function () { autoGrow(inp, window.innerHeight * .5); }; }
            $('modal').hidden = false;
            var close = function (v) { hideAnim($('modal')); box.onclick = null; $('modal').onclick = null; resolve(v); };
            box.onclick = function (e) {
                var a = e.target.getAttribute('data-a');
                if (a === 'ok') close(inp ? inp.value : true);
                else if (a === 'no') close(null);
            };
            $('modal').onclick = function (e) { if (e.target === $('modal')) close(null); };
        });
    }
    function hideAnim(el) {
        if (!el || el.hidden) return;
        el.classList.add('closing');
        setTimeout(function () { el.hidden = true; el.classList.remove('closing'); }, 220);
    }
    function confirmBox(text, ok) { return modal({ text: text, ok: ok || '확인', danger: /삭제|지우/.test(ok || '') }); }

    function menu(items, top, anchor) {      // [{ label, fn, danger }], top: 맨 위에 넣을 요소, anchor: 이 버튼 위에 작게
        var box = $('menu-box');
        box.innerHTML = '';
        var mb = $('menu');
        mb.classList.toggle('anchored', !!anchor);
        if (anchor) { var ar = anchor.getBoundingClientRect(), hr = $('app').getBoundingClientRect(); mb.style.paddingBottom = (hr.bottom - ar.top + 8) + 'px'; mb.style.paddingLeft = Math.max(8, ar.left - hr.left) + 'px'; }
        else { mb.style.paddingBottom = ''; mb.style.paddingLeft = ''; }
        if (top) box.appendChild(top);
        items.forEach(function (it) {
            var b = document.createElement('button'); b.textContent = it.label; if (it.danger) b.className = 'danger';
            b.onclick = function () { hideAnim($('menu')); it.fn(); };
            box.appendChild(b);
        });
        // 손가락을 떼는 순간 메뉴가 눌리지 않게 잠깐 막기
        $('menu').style.pointerEvents = 'none';
        $('menu').hidden = false;
        setTimeout(function () { $('menu').style.pointerEvents = ''; }, 380);
    }
    $('menu').addEventListener('click', function (e) { if (e.target === $('menu')) hideAnim($('menu')); });

    // 꾹 누르기 (500ms) · PC 오른쪽 클릭
    function onLongPress(root, selector, fn) {
        var t = null, sx = 0, sy = 0, fired = false;
        root.addEventListener('pointerdown', function (e) {
            var el = e.target.closest(selector); if (!el || !root.contains(el)) return;
            if (e.button && e.button !== 0) return;
            fired = false; sx = e.clientX; sy = e.clientY;
            clearTimeout(t); t = setTimeout(function () { fired = true; if (navigator.vibrate) navigator.vibrate(10); fn(el); }, 500);
        });
        root.addEventListener('pointermove', function (e) { if (t && (Math.abs(e.clientX - sx) > 8 || Math.abs(e.clientY - sy) > 8)) { clearTimeout(t); t = null; } });
        ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) { root.addEventListener(ev, function () { clearTimeout(t); t = null; }); });
        root.addEventListener('contextmenu', function (e) {
            var el = e.target.closest(selector); if (!el || !root.contains(el)) return;
            e.preventDefault(); if (!fired) fn(el);
        });
        root.addEventListener('click', function (e) { if (fired) { e.preventDefault(); e.stopPropagation(); fired = false; } }, true);
    }

    // ---------------------------------------------------------------- 화면 (이 기기에만)
    var FONTS = {
        pretendard: { label: '프리텐다드', family: "'Pretendard Variable', Pretendard" },
        system: { label: '아이폰 기본', family: '-apple-system, BlinkMacSystemFont, system-ui' },
        noto: { label: '노토 산스', family: "'Noto Sans KR Variable'", css: 'https://cdn.jsdelivr.net/npm/@fontsource-variable/noto-sans-kr@5/index.css' },
        nanum: { label: '나눔고딕', family: "'Nanum Gothic'", css: 'https://cdn.jsdelivr.net/npm/@fontsource/nanum-gothic@5/index.css', fixed: true },
        dodum: { label: '고운돋움', family: "'Gowun Dodum'", css: 'https://cdn.jsdelivr.net/npm/@fontsource/gowun-dodum@5/index.css', fixed: true },
        batang: { label: '고운바탕', family: "'Gowun Batang'", css: 'https://cdn.jsdelivr.net/npm/@fontsource/gowun-batang@5/index.css', fixed: true }
    };
    var WEIGHTS = [[300, '얇게'], [400, '보통'], [500, '중간'], [600, '굵게']];
    var VIEW_DEF = { fs: 11, fw: 400, font: 'pretendard', style: 'kakao', meBg: '#0b84fe', meFg: '#ffffff', pfz: 85, receipts: true, stamps: true, wait: 10 };
    var NSK = String(Core.repo().split('/')[1] || '').toLowerCase();   // 앱마다 따로 저장
    function viewPrefs() {
        try {
            var raw = localStorage.getItem('clip_view:' + NSK);
            if (raw === null) { raw = localStorage.getItem('clip_view') || '{}'; localStorage.setItem('clip_view:' + NSK, raw); }
            return Object.assign({}, VIEW_DEF, JSON.parse(raw));
        } catch (e) { return Object.assign({}, VIEW_DEF); }
    }
    function hexOK(v) { return /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(String(v || '').trim()); }
    function saveView(v) { try { localStorage.setItem('clip_view:' + NSK, JSON.stringify(v)); } catch (e) {} applyView(); }
    function applyView() {
        var v = viewPrefs(), f = FONTS[v.font] || FONTS.pretendard, app = $('app');
        app.style.setProperty('--fs', v.fs + 'px');
        app.style.setProperty('--fw', String(v.fw));
        app.style.setProperty('--pfz', String((v.pfz || 85) / 100));
        app.classList.toggle('imsg', v.style === 'imessage');
        app.style.setProperty('--me-bg', hexOK(v.meBg) ? v.meBg : VIEW_DEF.meBg);
        app.style.setProperty('--me-fg', hexOK(v.meFg) ? v.meFg : VIEW_DEF.meFg);
        var inp = document.getElementById('input'); if (inp) inp.placeholder = v.style === 'imessage' ? 'iMessage' : '메시지 입력';
        if (typeof renderChat === 'function' && document.getElementById('msgs')) { try { renderChat(); } catch (e) {} }
        paintOuter();
        app.style.setProperty('--font', f.family + ", -apple-system, BlinkMacSystemFont, system-ui, sans-serif");
        if (f.css && !document.querySelector('link[data-font="' + v.font + '"]')) {
            var l = document.createElement('link'); l.rel = 'stylesheet'; l.href = f.css; l.setAttribute('data-font', v.font); document.head.appendChild(l);
        }
    }
    // 사파리 시계 줄·주소창 뒤에 비치는 바깥 바탕색을 지금 화면에 맞추기
    function paintOuter() {
        var im = viewPrefs().style === 'imessage', onChat = !$('chat').hidden;
        var top = onChat ? (im ? '#f2f2f2' : '#b2c7da') : '#f4f5f7';
        var bottom = '#ffffff';
        document.documentElement.style.setProperty('--outer', onChat && !im ? top : bottom);
        document.documentElement.style.background = onChat && !im ? top : bottom;
        var tc = document.querySelector('meta[name=theme-color]'); if (tc) tc.content = top;
    }
    applyView();

    // ---------------------------------------------------------------- 탭
    var tab = 'chat';
    function showPage(id) {
        ['setup', 'chat', 'letters', 'letter-view', 'settings'].forEach(function (p) { $(p).hidden = p !== id; });
        $('tabs').hidden = id === 'setup';
    }
    function go(t) {
        tab = t;
        document.querySelectorAll('#tabs button').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-tab') === t); });
        showPage(t);
        paintOuter();
        if (t === 'chat') { renderChat(); scrollBottom(); }
        if (t === 'letters') renderLetters();
        if (t === 'settings') renderSettings();
    }
    $('tabs').addEventListener('click', function (e) {
        var b = e.target.closest('button'); if (!b) return;
        if (tab === 'settings' && dirty() && b.getAttribute('data-tab') !== 'settings') {
            confirmBox('저장하지 않은 설정이 있어요. 나갈까요?', '나가기').then(function (ok) { if (ok) { form = null; go(b.getAttribute('data-tab')); } });
            return;
        }
        go(b.getAttribute('data-tab'));
    });
    // 키보드 올라오면 아래 탭 숨기기
    document.addEventListener('focusin', function (e) { if (e.target.matches('textarea, input[type=text], input[type=search], input[type=password], input[type=number]')) $('app').classList.add('kb'); });
    document.addEventListener('focusout', function () { setTimeout(function () { if (!document.activeElement || !document.activeElement.matches('textarea, input')) $('app').classList.remove('kb'); }, 50); });

    // ---------------------------------------------------------------- 읽기
    async function loadAll() {
        var c = await Core.readJSON(CONFIG, null);
        cfgExists = !!c.data; cfg = c.data || {};
        var s = await Core.readJSON(CHAT, fallback());
        setStore(s.data);
    }
    function setStore(d) {
        d = d || fallback();
        d.chat = d.chat || []; d.letters = d.letters || {}; d.memory = d.memory || { summary: '', upto: '' };
        // 아직 저장 중인 내 메시지는 남겨 두기
        var have = {}; d.chat.forEach(function (m) { have[m.id] = 1; });
        store.chat.forEach(function (m) { if (pendingIds[m.id] && !have[m.id]) d.chat.push(m); });
        d.chat.sort(function (a, b) { return a.at < b.at ? -1 : a.at > b.at ? 1 : 0; });
        store = d;
    }
    async function reload(quiet) {
        try {
            var s = await Core.readJSON(CHAT, fallback());
            setStore(s.data);
            var c = await Core.readJSON(CONFIG, null);
            cfgExists = !!c.data; if (!form) cfg = c.data || {};
            if (tab === 'chat') { var atBottom = nearBottom(); renderChat(); if (atBottom) scrollBottom(); }
            if (tab === 'letters') renderLetters();
            if (!quiet) toast('새로 고쳤어요');
        } catch (e) { if (!quiet) toast(errMsg(e)); }
    }

    // ---------------------------------------------------------------- 채팅 그리기
    var msgs = $('msgs');
    function nearBottom() { return msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 120; }
    function scrollBottom() { requestAnimationFrame(function () { msgs.scrollTop = msgs.scrollHeight; }); }

    function avatarHTML(cls) {
        return '<div class="avatar ' + (cls || '') + (cfg.ai_photo ? '' : ' noimg') + '" data-avatar>' + esc((name('ai') || '?').slice(0, 1)) + '</div>';
    }
    function paintAvatars() {
        var els = document.querySelectorAll('[data-avatar]');
        if (!cfg.ai_photo) { els.forEach(function (el) { el.style.backgroundImage = ''; el.classList.add('noimg'); el.textContent = (name('ai') || '?').slice(0, 1); }); return; }
        Core.imageURL(cfg.ai_photo).then(function (u) {
            if (!u) return;
            document.querySelectorAll('[data-avatar]').forEach(function (el) { el.classList.remove('noimg'); el.style.backgroundImage = 'url("' + u + '")'; el.textContent = ''; });
        }).catch(function () {});
    }

    // 이모지를 그림으로 그려서 동그라미 정가운데에 (기기마다 이모지 글꼴 위치가 달라 글자로는 위아래가 어긋남)
    // ---------------------------------------------------------------- 효과 (아이메시지처럼 — 말풍선 효과 + 화면 효과)
    var SCREEN_FX = [['balloon', '풍선'], ['confetti', '색종이'], ['love', '하트'], ['fireworks', '불꽃놀이'], ['celebration', '축하'], ['lasers', '레이저'], ['echo', '에코'], ['spotlight', '스포트라이트']];
    var BUBBLE_FX = [['slam', '쾅'], ['loud', '크게'], ['gentle', '살짝'], ['ink', '투명 잉크']];
    var FX_WORDS = [
        ['balloon', /생일\s*축하|생축|happy\s*birth\s*day/i],
        ['fireworks', /새해\s*복|해피\s*뉴\s*이어|happy\s*new\s*year/i],
        ['celebration', /메리\s*크리스마스|merry\s*christmas/i],
        ['confetti', /축하|합격|congrat/i],
        ['love', /사랑해|사랑한다|사랑합니다|러브\s*유|love\s*you/i],
        ['lasers', /pew\s*pew|퓨\s*퓨/i]
    ];
    function fxOf(m) {
        if (m.fx) return m.fx;
        var t = stripOOC(String(m.text || ''));
        for (var i = 0; i < FX_WORDS.length; i++) if (FX_WORDS[i][1].test(t)) return FX_WORDS[i][0];
        return '';
    }
    var fxTimer = null;
    function playFx(kind, m) {
        var old = $('fx'); if (old) old.remove();
        var box = document.createElement('div'); box.id = 'fx'; box.className = 'fx fx-' + kind;
        var W = window.innerWidth, H = window.innerHeight, html = [], dur = 5200;
        var COL = ['#ff6b81', '#ffd43b', '#4dabf7', '#69db7c', '#b197fc', '#ff922b'];
        function rnd(a, b) { return a + Math.random() * (b - a); }
        var i;
        if (kind === 'balloon') {
            for (i = 0; i < 12; i++) { var bw = rnd(46, 66);
                html.push('<i style="left:' + rnd(-20, W - 30) + 'px;width:' + bw + 'px;height:' + (bw * 1.18) + 'px;--c:' + COL[i % 6] + ';animation-delay:' + rnd(0, 1.1) + 's;animation-duration:' + rnd(3.4, 4.6) + 's;--sway:' + rnd(-40, 40) + 'px"></i>'); }
        } else if (kind === 'confetti') {
            for (i = 0; i < 110; i++) html.push('<i style="left:' + rnd(0, W) + 'px;width:' + rnd(6, 9) + 'px;height:' + rnd(10, 15) + 'px;background:' + COL[i % 6] + ';animation-delay:' + rnd(0, 1) + 's;animation-duration:' + rnd(2.6, 3.8) + 's;--sway:' + rnd(-80, 80) + 'px;--rot:' + rnd(360, 1080) + 'deg"></i>');
        } else if (kind === 'love') {
            html.push('<b class="big-heart"></b>'); dur = 3200;
        } else if (kind === 'fireworks') {
            html.push('<s class="shade"></s>');
            for (var k = 0; k < 6; k++) {
                var cx = rnd(W * .15, W * .85), cy = rnd(H * .15, H * .55), dl = .3 + k * .55, c = COL[k % 6];
                for (i = 0; i < 26; i++) { var ang = i / 26 * Math.PI * 2, rr = rnd(70, 120);
                    html.push('<i style="left:' + cx + 'px;top:' + cy + 'px;background:' + c + ';box-shadow:0 0 8px ' + c + ';--x:' + (Math.cos(ang) * rr) + 'px;--y:' + (Math.sin(ang) * rr) + 'px;animation-delay:' + dl + 's"></i>'); }
            }
            dur = 5000;
        } else if (kind === 'celebration') {
            for (i = 0; i < 70; i++) html.push('<i style="right:' + rnd(-10, 40) + 'px;top:' + rnd(-10, 40) + 'px;width:' + rnd(3, 7) + 'px;height:' + rnd(3, 7) + 'px;--x:' + (-rnd(W * .3, W * 1.1)) + 'px;--y:' + rnd(H * .2, H * .9) + 'px;animation-delay:' + rnd(0, 1.6) + 's;animation-duration:' + rnd(1.8, 2.8) + 's"></i>');
        } else if (kind === 'lasers') {
            html.push('<s class="shade"></s>');
            for (i = 0; i < 8; i++) html.push('<i style="--c:' + COL[i % 6] + ';--a:' + (-80 + i * 22) + 'deg;animation-delay:' + (i * .07) + 's"></i>');
            dur = 4200;
        } else if (kind === 'echo') {
            var t = esc(stripOOC(String((m && m.text) || '')).slice(0, 30));
            var me = m && m.from === 'me';
            for (i = 0; i < 26; i++) html.push('<i class="' + (me ? 'me' : '') + '" style="left:' + rnd(-40, W - 60) + 'px;top:' + rnd(0, H - 40) + 'px;--x:' + rnd(-160, 160) + 'px;--y:' + rnd(-200, 200) + 'px;--sc:' + rnd(.5, 1.1) + ';animation-delay:' + rnd(0, 1.2) + 's">' + t + '</i>');
            dur = 4200;
        } else if (kind === 'spotlight') {
            var el = m && document.querySelector('#msgs .bubble[data-id="' + m.id + '"], #msgs [data-id="' + m.id + '"]');
            var r = el ? el.getBoundingClientRect() : { left: W / 2 - 60, top: H / 2 - 20, width: 120, height: 40 };
            var cy = Math.min(Math.max(r.top + r.height / 2, 140), H - 170);
            box.style.setProperty('--sx', (r.left + r.width / 2) + 'px'); box.style.setProperty('--sy', cy + 'px');
            box.style.setProperty('--sr', (Math.max(r.width, r.height) / 2 + 40) + 'px');
            html.push('<s class="shade"></s>'); dur = 4200;
        }
        box.innerHTML = html.join('');
        box.style.setProperty('--h', H + 'px'); box.style.setProperty('--w', W + 'px');
        $('app').appendChild(box);
        clearTimeout(fxTimer);
        fxTimer = setTimeout(function () { box.classList.add('out'); setTimeout(function () { box.remove(); }, 500); }, dur);
    }
    // 보내기 버튼 꾹 → 효과와 함께 보내기
    function fxPicker() {
        if (!input.value.trim()) { toast('먼저 보낼 말을 써 주세요'); return; }
        var top = document.createElement('div'); top.className = 'fx-pick';
        top.innerHTML = '<div class="h">말풍선</div><div class="g">' + BUBBLE_FX.map(function (x) { return '<button type="button" data-b="' + x[0] + '">' + x[1] + '</button>'; }).join('') + '</div>'
            + '<div class="h">화면</div><div class="g">' + SCREEN_FX.map(function (x) { return '<button type="button" data-s="' + x[0] + '">' + x[1] + '</button>'; }).join('') + '</div>';
        top.onclick = function (e) {
            var b = e.target.closest('button'); if (!b) return;
            hideAnim($('menu'));
            send(b.getAttribute('data-b') ? { bfx: b.getAttribute('data-b') } : { fx: b.getAttribute('data-s') });
        };
        menu([], top);
    }
    var inkOpen = {};

    var tapCache = {};
    function tapImg(e) {
        if (tapCache[e]) return tapCache[e];
        try {
            var S = 96, c = document.createElement('canvas'); c.width = S; c.height = S;
            var x = c.getContext('2d');
            x.font = '64px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
            x.textBaseline = 'alphabetic'; x.textAlign = 'left';
            var mt = x.measureText(e);
            var w = (mt.actualBoundingBoxLeft || 0) + (mt.actualBoundingBoxRight || mt.width);
            var h = (mt.actualBoundingBoxAscent || 52) + (mt.actualBoundingBoxDescent || 12);
            x.fillText(e, (S - w) / 2 + (mt.actualBoundingBoxLeft || 0), (S - h) / 2 + (mt.actualBoundingBoxAscent || 52));
            return (tapCache[e] = c.toDataURL('image/png'));
        } catch (err) { return ''; }
    }
    function tapHTML(m) {
        var e = m.react || m.ai_react;
        if (!e) return '';
        var src = tapImg(e);
        return '<span class="tap' + (m.react ? '' : ' by-ai') + '">' + (src ? '<img alt="' + esc(e) + '" src="' + src + '">' : esc(e)) + '</span>';
    }
    function bubbleHTML(m) {
        var raw = String(m.text || '');
        var t = stripOOC(raw), tp = tapHTML(m);
        if (m.img) {
            return '<div class="photo ' + (m.land ? 'land' : 'port') + '" data-id="' + esc(m.id) + '" data-img="' + esc(m.img) + '"><img alt="" data-src="' + esc(m.img) + '">' + (t ? '' : tp) + '</div>'
                + (t ? '<div class="bubble" data-id="' + esc(m.id) + '">' + linkify(t) + tp + '</div>' : '');
        }
        if (m.from === 'ai') {
            var ph = PHOTO_RE.exec(raw.trim());
            if (ph) return '<div class="photo land photo-card" data-id="' + esc(m.id) + '"><span class="cam">📷</span><span>' + esc(ph[1]) + '</span>' + tp + '</div>';
        }
        if (m.call !== undefined) {      // 통화 기록 (보이스톡처럼)
            var cs = Number(m.call), lab = cs < 0 ? '취소된 통화' : '음성 통화';
            var dur = cs < 0 ? '' : (cs >= 3600 ? Math.floor(cs / 3600) + ':' + two(Math.floor(cs / 60) % 60) : Math.floor(cs / 60)) + ':' + two(cs % 60);
            return '<div class="bubble callrec" data-id="' + esc(m.id) + '"><span class="cr-ic"><i class="mi mi-phone"></i></span><span class="cr-tx"><b>' + lab + '</b>'
                + (dur ? '<small>' + dur + '</small>' : '') + '</span>' + tp + '</div>';
        }
        if (m.from === 'me' && !t && hasOOC(raw)) return '<span class="ooc-chip" data-id="' + esc(m.id) + '" data-ooc="1">OOC</span>';
        return '<div class="bubble" data-id="' + esc(m.id) + '">' + linkify(m.from === 'me' ? t : raw) + tp + '</div>';
    }

    function renderChat() {
        $('head-name').textContent = name('ai');
        var vp = viewPrefs(), list = store.chat, imsg = vp.style === 'imessage', rcpt = vp.receipts !== false;
        var anim = primed, fxKind = '', fxMsg = null;
        var start = Math.max(0, list.length - shown);
        var out = [];
        if (start > 0) out.push('<button class="more-btn" id="btn-more">이전 대화 더 보기</button>');
        var lastMine = null;
        for (var j = list.length - 1; j >= 0; j--) if (list[j].from === 'me') { lastMine = list[j]; break; }
        var showRetry = failed && lastMine && lastMine.at > (store.answered_upto || '') && !running;
        // 읽음 표시: 내 메시지 뒤에 시우 메시지가 있으면 읽은 것
        var lastAIat = ''; list.forEach(function (x) { if (x.from === 'ai' && x.at > lastAIat) lastAIat = x.at; });
        var readAt = '';
        if (lastMine) list.forEach(function (x) { if (x.from === 'ai' && x.at >= lastMine.at && (!readAt || x.at < readAt)) readAt = x.at; });

        for (var i = start; i < list.length; i++) {
            var m = list[i], prev = i > start ? list[i - 1] : null, next = list[i + 1];
            if (imsg) {      // 아이메시지: 날짜가 바뀌거나 1시간 넘게 비면 가운데 시간 표시
                if (vp.stamps !== false && (!prev || dayOf(prev.at) !== dayOf(m.at) || minutesBetween(prev.at, m.at) > 60)) out.push('<div class="day stamp"><span>' + stampLabel(m.at) + '</span></div>');
            } else if (!prev || dayOf(prev.at) !== dayOf(m.at)) out.push('<div class="day"><span>' + dayLabel(dayOf(m.at)) + '</span></div>');
            var sameAsPrev = prev && prev.from === m.from && dayOf(prev.at) === dayOf(m.at);
            var first = !sameAsPrev || (m.from === 'ai' && prev.at.slice(0, 16) !== m.at.slice(0, 16) && prev.at !== m.at && minutesBetween(prev.at, m.at) > 5);
            var lastOfMinute = !next || next.from !== m.from || next.at.slice(0, 16) !== m.at.slice(0, 16);
            var lastOfGroup = !next || next.from !== m.from || dayOf(next.at) !== dayOf(m.at);
            if (running && m.from === 'ai' && i === list.length - 1) lastOfGroup = false;   // 아래에 '입력 중' 말풍선이 붙음
            var lc = (lastOfGroup ? ' last' : '') + (anim && !known[m.id] ? ' pop' + (m.bfx && m.bfx !== 'ink' ? ' bfx-' + m.bfx : '') : '') + (m.react || m.ai_react ? ' reacted' : '')
                + (m.bfx === 'ink' && !inkOpen[m.id] ? ' ink' : '') + (selecting && selIds[m.id] ? ' sel' : '');
            if (anim && !known[m.id] && !fxKind) { fxKind = fxOf(m); fxMsg = m; }
            known[m.id] = 1;
            var unread = rcpt && !imsg && m.from === 'me' && m.at > lastAIat ? '<span class="one">1</span>' : '';
            var meta = '<div class="meta">' + unread + (m.fav ? '<span class="fav">♥</span>' : '') + (lastOfMinute ? '<span>' + timeLabel(m.at) + '</span>' : '') + '</div>';
            var retry = (showRetry && m === lastMine) ? '<button class="retry" id="btn-retry" aria-label="다시 요청">↻</button>' : '';
            if (m.from === 'me') {
                out.push('<div class="row me' + (first ? ' first-me gap' : '') + lc + '"><div class="stack">' + bubbleHTML(m) + meta + retry + '</div></div>');
                if (rcpt && imsg && m === lastMine && !showRetry) out.push('<div class="receipt">' + (readAt ? '읽음 ' + String(readAt).slice(11, 16) : '전달됨') + '</div>');
            } else if (first) {
                out.push('<div class="row ai first gap' + lc + '">' + avatarHTML() + '<div class="ai-col"><div class="nm">' + esc(name('ai')) + '</div><div class="stack">' + bubbleHTML(m) + meta + '</div></div></div>');
            } else {
                out.push('<div class="row ai' + lc + '"><div class="stack">' + bubbleHTML(m) + meta + '</div></div>');
            }
        }
        if (running) {
            var lastAI = list.length && list[list.length - 1].from === 'ai';
            out.push(lastAI ? '<div class="row ai last"><div class="stack"><div class="bubble typing"><i></i><i></i><i></i></div></div></div>'
                : '<div class="row ai first gap last">' + avatarHTML() + '<div class="ai-col"><div class="nm">' + esc(name('ai')) + '</div><div class="stack"><div class="bubble typing"><i></i><i></i><i></i></div></div></div></div>');
        }
        msgs.innerHTML = out.join('');
        if (fxKind && vp.fx !== false) setTimeout(function () { playFx(fxKind, fxMsg); }, fxKind === 'spotlight' ? 350 : 0);
        $('head-avatar').setAttribute('data-avatar', '');
        try { updateAsk(); } catch (e) {}
        updateUnread();
        paintAvatars();
        msgs.querySelectorAll('img[data-src]').forEach(function (img) {
            Core.imageURL(img.getAttribute('data-src')).then(function (u) { if (u) img.src = u; }).catch(function () {});
        });
        var more = $('btn-more');
        if (more) more.onclick = function () { var h = msgs.scrollHeight; shown += PAGE; renderChat(); msgs.scrollTop = msgs.scrollHeight - h; };
        var rt = $('btn-retry');
        if (rt) rt.onclick = function () { failed = false; trigger(); };
    }
    function stampLabel(at) {
        var p = dayOf(at).split('-').map(Number), today = dayOf(stamp());
        var hm = String(at).slice(11, 16);
        if (dayOf(at) === today) return '오늘 ' + hm;
        return p[0] + '년 ' + p[1] + '월 ' + p[2] + '일 ' + hm;
    }
    function minutesBetween(a, b) { return Math.abs(new Date(b) - new Date(a)) / 60000; }

    msgs.addEventListener('scroll', function () {
        if (msgs.scrollTop < 40 && store.chat.length > shown) { var h = msgs.scrollHeight; shown += PAGE; renderChat(); msgs.scrollTop = msgs.scrollHeight - h; }
    });
    msgs.addEventListener('click', function (e) {
        var ph = e.target.closest('.photo[data-img]');
        if (ph) { var img = ph.querySelector('img'); if (img && img.src) { $('viewer-img').src = img.src; $('viewer').hidden = false; } }
    });
    $('viewer').addEventListener('click', function () { hideAnim($('viewer')); });
    // OOC 칩 두 번 누르면 원문 수정
    var lastTap = { id: '', t: 0 };
    msgs.addEventListener('click', function (e) {
        var c = e.target.closest('[data-ooc]'); if (!c) return;
        var id = c.getAttribute('data-id'), now = Date.now();
        if (lastTap.id === id && now - lastTap.t < 400) { lastTap.id = ''; editMsg(id); }
        else lastTap = { id: id, t: now };
    });
    onLongPress(msgs, '[data-id]', function (el) { if (!selecting) msgMenu(el.getAttribute('data-id')); });
    msgs.addEventListener('click', function (e) {     // 선택 모드: 말풍선 줄을 누르면 고르기
        if (!selecting) return;
        var row = e.target.closest('.row'); if (!row) return;
        var d = row.querySelector('[data-id]'); if (!d) return;
        e.preventDefault(); e.stopPropagation();
        var id = d.getAttribute('data-id');
        if (selIds[id]) delete selIds[id]; else selIds[id] = 1;
        row.classList.toggle('sel', !!selIds[id]); updateSel();
    }, true);
    msgs.addEventListener('click', function (e) {     // 투명 잉크: 누르면 보임
        var row = e.target.closest('.row.ink'); if (!row) return;
        var d = row.querySelector('[data-id]'); if (d) inkOpen[d.getAttribute('data-id')] = 1;
        row.classList.remove('ink'); e.stopPropagation();
    }, true);
    (function () {      // 보내기 꾹 (키보드가 내려가며 화면이 움직여도 끊기지 않게 따로 처리)
        var sb = $('btn-send'), t = null, fired = false;
        sb.addEventListener('pointerdown', function () { fired = false; clearTimeout(t); t = setTimeout(function () { fired = true; if (navigator.vibrate) navigator.vibrate(10); fxPicker(); }, 500); });
        ['pointerup', 'pointercancel'].forEach(function (ev) { sb.addEventListener(ev, function () { clearTimeout(t); t = null; }); });
        sb.addEventListener('mousedown', function (e) { e.preventDefault(); });   // PC: 입력칸 포커스 유지
        sb.addEventListener('contextmenu', function (e) { e.preventDefault(); });
        sb.addEventListener('click', function (e) { if (fired) { e.preventDefault(); e.stopPropagation(); fired = false; } }, true);
    })();

    function findMsg(id) { for (var i = 0; i < store.chat.length; i++) if (store.chat[i].id === id) return store.chat[i]; return null; }
    var TAPS = ['❤️', '👍', '👎', '😂', '‼️', '❓'];
    function firstEmoji(v) {
        v = String(v || '').trim(); if (!v) return '';
        if (window.Intl && Intl.Segmenter) { var it = new Intl.Segmenter('ko', { granularity: 'grapheme' }).segment(v)[Symbol.iterator]().next(); return it.value ? it.value.segment : ''; }
        return Array.from(v)[0];
    }
    function setReact(id, e) {
        var m = findMsg(id); if (!m) return;
        var v = m.react === e ? '' : e;
        var at = v && m.from === 'ai' ? stamp() : '';
        if (v) m.react = v; else delete m.react;
        if (at) m.react_at = at; else delete m.react_at;
        renderChat();
        patchMsg(id, function (x) { if (v) x.react = v; else delete x.react; if (at) x.react_at = at; else delete x.react_at; }, '반응')
            .then(function () { if (at) schedule(); });      // 캐릭터 말에 반응하면 가끔 그 반응에 한마디
    }
    function msgMenu(id) {
        var m = findMsg(id); if (!m) return;
        var bar = document.createElement('div'); bar.className = 'tapbar';
        TAPS.concat(['+']).forEach(function (e) {
            var b = document.createElement('button'); b.type = 'button'; b.textContent = e;
            if (e === '+') b.className = 'more';
            else if (m.react === e) b.className = 'on';
            b.onclick = async function () {
                hideAnim($('menu'));
                if (e !== '+') { setReact(id, e); return; }
                var v = await modal({ title: '이모지 반응', text: '달고 싶은 이모지 하나를 넣어요.', input: true, ok: '달기' });
                var one = firstEmoji(v); if (one) setReact(id, one);
            };
            bar.appendChild(b);
        });
        menu([
            { label: m.fav ? '♡ 하트 빼기' : '♥ 하트', fn: function () { toggleFav(id); } },
            { label: '수정', fn: function () { editMsg(id); } },
            { label: '복사', fn: function () { copy(m.from === 'me' ? (stripOOC(m.text) || m.text) : m.text); } },
            { label: '선택', fn: function () { startSelect(id); } },
            { label: '삭제', danger: true, fn: function () { deleteMsg(id); } }
        ], bar);
    }
    async function patchMsg(id, fn, msg) {
        try {
            var d = await Core.modifyJSON(CHAT, fallback(), function (data) {
                (data.chat || []).forEach(function (x) { if (x.id === id) fn(x); });
            }, msg);
            setStore(d); renderChat();
        } catch (e) { toast(errMsg(e)); }
    }
    function toggleFav(id) {
        var m = findMsg(id); var v = !m.fav;
        m.fav = v; renderChat();
        patchMsg(id, function (x) { if (v) x.fav = true; else delete x.fav; }, '하트');
    }
    async function editMsg(id) {
        var m = findMsg(id); if (!m) return;
        var v = await modal({ title: '수정', input: true, value: m.text || '', ok: '저장' });
        if (v === null || v === m.text) return;
        m.text = v; renderChat();
        patchMsg(id, function (x) { x.text = v; }, '수정');
    }
    // ---------------------------------------------------------------- 여러 개 골라 지우기 (아이메시지처럼)
    var selecting = false, selIds = {};
    function startSelect(id) {
        selecting = true; selIds = {}; if (id) selIds[id] = 1;
        $('app').classList.add('selecting'); $('selbar').hidden = false;
        renderChat(); updateSel();
    }
    function endSelect() {
        selecting = false; selIds = {};
        $('app').classList.remove('selecting'); $('selbar').hidden = true;
        renderChat(); updateAsk();
    }
    function updateSel() {
        var n = Object.keys(selIds).length;
        $('sel-count').textContent = n ? n + '개 선택됨' : '메시지 선택';
        $('sel-del').disabled = !n;
    }
    $('sel-cancel').addEventListener('click', endSelect);
    $('sel-del').addEventListener('click', async function () {
        var ids = Object.assign({}, selIds), n = Object.keys(ids).length; if (!n) return;
        if (!(await confirmBox(n + '개의 메시지를 지울까요?', '삭제'))) return;
        store.chat = store.chat.filter(function (x) { return !ids[x.id]; });
        endSelect();
        try {
            setStore(await Core.modifyJSON(CHAT, fallback(), function (data) { data.chat = (data.chat || []).filter(function (x) { return !ids[x.id]; }); }, n + '개 삭제'));
            renderChat();
        } catch (e) { toast(errMsg(e)); }
    });

    async function deleteMsg(id) {
        if (!(await confirmBox('이 말풍선을 지울까요?', '삭제'))) return;
        store.chat = store.chat.filter(function (x) { return x.id !== id; }); renderChat();
        try {
            var d = await Core.modifyJSON(CHAT, fallback(), function (data) { data.chat = (data.chat || []).filter(function (x) { return x.id !== id; }); }, '삭제');
            setStore(d); renderChat();
        } catch (e) { toast(errMsg(e)); }
    }
    function jumpTo(id) {
        var idx = -1; store.chat.forEach(function (m, i) { if (m.id === id) idx = i; });
        if (idx < 0) return;
        if (store.chat.length - idx > shown) shown = store.chat.length - idx + 20;
        closeSheet(); $('profile').hidden = true; go('chat');
        setTimeout(function () {
            var el = msgs.querySelector('[data-id="' + CSS.escape(id) + '"]');
            if (!el) return;
            el.scrollIntoView({ block: 'center' });
            var b = el.classList.contains('bubble') || el.classList.contains('photo') ? el : el.querySelector('.bubble') || el;
            b.classList.remove('flash'); void b.offsetWidth; b.classList.add('flash');
        }, 60);
    }

    // ---------------------------------------------------------------- 보내기
    var input = $('input');
    function syncComposer() { $('composer').classList.toggle('has-text', !!input.value.trim()); }
    input.addEventListener('input', function () { autoGrow(input, 130); syncComposer(); if (timer) schedule(); });   // 쓰는 중이면 조금 더 기다림
    input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && isPC()) { e.preventDefault(); send(); }
    });
    $('composer').addEventListener('submit', function (e) { e.preventDefault(); send(); input.focus(); });
    $('btn-photo').addEventListener('click', function () {
        menu([
            { label: '사진 보내기', fn: function () { $('photo-input').click(); } },
            { label: '상황 넘기기', fn: sceneMenu }
        ], null, $('btn-photo'));
    });
    // 상황 넘기기: 채팅방엔 아무것도 안 뜨고, 캐릭터만 앞 장면이 끝났다는 걸 앎
    var SCENES = [
        ['조금 뒤로 (1시간쯤 뒤)', '1시간쯤 지났어. 앞 상황은 자연스럽게 정리됐어.'],
        ['다음 날 아침으로', '다음 날 아침이 됐어. 지난밤 상황은 끝났어.'],
        ['방금 장면은 없던 걸로', '방금 상황(직접 만나거나 집 앞에 오거나 재촉하던 장면 등)은 없던 걸로 해. 지금도 각자 있는 곳에서 메신저로 이야기하는 중이야.']
    ];
    function sceneMenu() {
        setTimeout(function () {
            menu(SCENES.map(function (x) { return { label: x[0], fn: function () { addScene(x[1]); } }; }).concat([
                { label: '직접 쓰기', fn: async function () {
                    var v = await modal({ title: '상황 넘기기', input: true, value: '', ok: '넘기기', placeholder: '예: 공연 끝나고 집에 들어온 뒤야' });
                    if (v && v.trim()) addScene(v.trim());
                } }
            ]), null, $('btn-photo'));
        }, 260);
    }
    async function addScene(text) {
        var sc = { at: stamp(), text: text };
        (store.scenes = store.scenes || []).push(sc);
        toast('상황을 넘겼어요. 다음 답장부터 반영돼요');
        try {
            setStore(await Core.modifyJSON(CHAT, fallback(), function (d) {
                d.scenes = (d.scenes || []).concat([sc]).slice(-50);
            }, '상황 넘기기'));
        } catch (e) { toast(errMsg(e)); }
    }
    $('photo-input').addEventListener('change', async function () {
        var f = this.files && this.files[0]; this.value = '';
        if (!f) return;
        var m = { id: uid('m'), from: 'me', text: '', at: stamp() };
        toast('사진 올리는 중…', 8000);
        saving++;
        try {
            var up = await Core.uploadImage(f, 'chat');
            m.img = up.path; m.land = up.land;
            pendingIds[m.id] = 1; store.chat.push(m); renderChat(); scrollBottom();
            await Core.modifyJSON(CHAT, fallback(), function (d) { if (!d.chat.some(function (x) { return x.id === m.id; })) d.chat.push(m); }, '사진');
            toast('보냈어요');
            schedule();
        } catch (e) {
            store.chat = store.chat.filter(function (x) { return x.id !== m.id; }); renderChat();
            toast(errMsg(e));
        } finally { saving--; delete pendingIds[m.id]; }
    });

    async function send(opt) {
        var text = input.value.replace(/\s+$/, '');
        if (!text.trim()) return;
        var m = { id: uid('m'), from: 'me', text: text, at: stamp() };
        if (opt && opt.fx) m.fx = opt.fx;
        if (opt && opt.bfx) m.bfx = opt.bfx;
        pendingIds[m.id] = 1;
        store.chat.push(m); failed = false;
        input.value = ''; autoGrow(input, 130); syncComposer(); markSeen();
        renderChat(); scrollBottom();
        saving++;
        try {
            await Core.modifyJSON(CHAT, fallback(), function (d) { if (!d.chat.some(function (x) { return x.id === m.id; })) d.chat.push(m); }, '메시지');
        } catch (e) {
            store.chat = store.chat.filter(function (x) { return x.id !== m.id; });
            if (!input.value) { input.value = text; autoGrow(input, 130); }
            renderChat(); toast(errMsg(e));
            return;
        } finally { saving--; delete pendingIds[m.id]; }
        if (!stripOOC(text) && hasOOC(text)) { toast('다음 답부터 반영돼요'); return; }
        schedule();
    }
    // 답장 부르기: 마지막 메시지 뒤 N초 기다림 (0이면 '답장 받기'를 눌렀을 때만)
    function waitSec() { var w = viewPrefs().wait; return w === undefined ? 10 : Number(w); }
    function schedule() {
        clearTimeout(timer); timer = null;
        var w = waitSec();
        if (w > 0) timer = setTimeout(trigger, w * 1000);
        updateAsk();
    }
    function updateAsk() {
        var lastAI = '', lastMe = '';
        store.chat.forEach(function (m) { if (m.from === 'ai' && m.at > lastAI) lastAI = m.at; if (m.from === 'me' && m.call === undefined && m.at > lastMe) lastMe = m.at; });
        store.chat.forEach(function (m) { if (m.react_at && m.react_at > (store.answered_upto || '') && m.react_at > lastMe) lastMe = m.react_at; });
        $('askbar').hidden = !(waitSec() === 0 && lastMe > lastAI && !running);
    }
    $('btn-ask').addEventListener('click', function () { $('askbar').hidden = true; trigger(); });
    function trigger() {
        clearTimeout(timer);
        if (saving > 0) { timer = setTimeout(trigger, 800); return; }
        if (running) { again = true; return; }
        runChat();
    }
    async function runChat() {
        running = true; failed = false;
        if (tab === 'chat') { renderChat(); scrollBottom(); }
        var old = store.updated_at, r = 'failure';
        try { r = await Core.runAI('chat'); } catch (e) { toast(errMsg(e)); }
        if (r === 'success') {
            try { setStore(await Core.reloadUntilChanged(CHAT, fallback(), old)); } catch (e) {}
        } else {
            failed = true;
            toast('답장을 못 받았어요. GitHub → Actions → ai 기록을 확인해 주세요', 4000);
        }
        running = false;
        if (tab === 'chat') { renderChat(); scrollBottom(); }
        if (again) { again = false; failed = false; runChat(); }
    }

    // ---------------------------------------------------------------- 검색 · 하트
    function openSheet(title, search) {
        $('sheet-title').textContent = title; $('sheet').hidden = false;
        $('sheet-search').hidden = !search; $('sheet-search').value = '';
        $('sheet-body').innerHTML = '';
        if (search) setTimeout(function () { $('sheet-search').focus(); }, 50);
    }
    function closeSheet() { hideAnim($('sheet')); }
    $('sheet-close').addEventListener('click', closeSheet);
    function resHTML(m, q) {
        var t = m.img ? '(사진) ' + stripOOC(m.text) : (m.from === 'me' ? stripOOC(m.text) || m.text : m.text);
        var h = esc(t);
        if (q) h = h.split(esc(q)).join('<mark>' + esc(q) + '</mark>');
        return '<button class="res" data-jump="' + esc(m.id) + '"><div class="t">' + h + '</div><div class="s">' + esc(name(m.from)) + ' · '
            + dayLabel(dayOf(m.at)) + ' ' + timeLabel(m.at) + '</div></button>';
    }
    $('sheet-body').addEventListener('click', function (e) { var b = e.target.closest('[data-jump]'); if (b) jumpTo(b.getAttribute('data-jump')); });
    $('btn-search').addEventListener('click', function () { openSheet('검색', true); });
    $('sheet-search').addEventListener('input', function () {
        var q = this.value.trim();
        if (!q) { $('sheet-body').innerHTML = ''; return; }
        var hits = store.chat.filter(function (m) { return String(m.from === 'me' ? stripOOC(m.text) : m.text).indexOf(q) >= 0; }).reverse();
        $('sheet-body').innerHTML = hits.length ? hits.slice(0, 200).map(function (m) { return resHTML(m, q); }).join('') : '<div class="empty">찾은 게 없어요</div>';
    });
    $('btn-favs').addEventListener('click', function () {
        openSheet('하트', false);
        var favs = store.chat.filter(function (m) { return m.fav; }).reverse();
        $('sheet-body').innerHTML = favs.length ? favs.map(function (m) { return resHTML(m); }).join('') : '<div class="empty">말풍선을 꾹 눌러 하트를 눌러 보세요</div>';
    });
    $('btn-reload').addEventListener('click', function () { reload(false); });

    // ---------------------------------------------------------------- 전화 화면 (보여 주기만)
    var callT = null, callStart = 0;
    function two(n) { return String(n).padStart(2, '0'); }
    function openCall() {
        $('call-name').textContent = name('ai'); paintAvatars();
        $('call-time').textContent = '연결 중…';
        document.querySelectorAll('#call [data-c]').forEach(function (b) { b.classList.remove('on'); });
        var bg = $('call-bg'); bg.style.backgroundImage = ''; bg.classList.remove('photo-bg');
        if (cfg.call_bg) Core.imageURL(cfg.call_bg).then(function (u) { if (u) { bg.style.backgroundImage = 'url("' + u + '")'; bg.classList.add('photo-bg'); } }).catch(function () {});
        $('call').hidden = false;
        clearInterval(callT); callStart = 0;
        setTimeout(function () {
            if ($('call').hidden) return;
            callStart = Date.now(); tick();
            callT = setInterval(tick, 1000);
        }, 1600);
    }
    function tick() {
        var s = Math.floor((Date.now() - callStart) / 1000), h = Math.floor(s / 3600);
        $('call-time').textContent = (h ? h + ':' : '') + two(Math.floor(s / 60) % 60) + ':' + two(s % 60);
    }
    $('call').addEventListener('click', function (e) {
        var b = e.target.closest('[data-c]'); if (b) b.classList.toggle('on');
    });
    $('call-end').addEventListener('click', function () {
        clearInterval(callT);
        var secs = callStart ? Math.floor((Date.now() - callStart) / 1000) : -1;
        callStart = 0;
        $('call-time').textContent = '통화 종료';
        setTimeout(function () { hideAnim($('call')); }, 700);
        addCallLog(secs);
    });
    async function addCallLog(secs) {   // 통화를 끊으면 채팅에 통화 기록이 남음 (답장을 부르지는 않음)
        var m = { id: uid('m'), from: 'me', text: '', call: secs, at: stamp() };
        pendingIds[m.id] = 1; store.chat.push(m); renderChat(); scrollBottom();
        try {
            await Core.modifyJSON(CHAT, fallback(), function (d) { if (!d.chat.some(function (x) { return x.id === m.id; })) d.chat.push(m); }, '통화 기록');
        } catch (e) { store.chat = store.chat.filter(function (x) { return x.id !== m.id; }); renderChat(); toast(errMsg(e)); }
        finally { delete pendingIds[m.id]; }
    }
    $('btn-back').addEventListener('click', function () { markSeen(); go('letters'); });
    $('btn-profile').addEventListener('click', function () { openProfile(); });

    // ---------------------------------------------------------------- 밀린 수 (마지막으로 확인한 뒤 온 시우 메시지)
    function seenAt() { try { return localStorage.getItem('clip_seen:' + NSK) || ''; } catch (e) { return ''; } }
    function markSeen() {
        var last = ''; store.chat.forEach(function (m) { if (m.from === 'ai' && m.at > last) last = m.at; });
        try { localStorage.setItem('clip_seen:' + NSK, last || stamp()); } catch (e) {}
        updateUnread();
    }
    function updateUnread() {
        var s = seenAt();
        if (!s) {
            var last = ''; store.chat.forEach(function (m) { if (m.from === 'ai' && m.at > last) last = m.at; });
            s = last || stamp(); try { localStorage.setItem('clip_seen:' + NSK, s); } catch (e) {}
        }
        var n = store.chat.filter(function (m) { return m.from === 'ai' && m.at > s; }).length;
        $('unread').textContent = n > 999 ? '999+' : String(n); $('unread').hidden = n === 0;
        $('btn-back').classList.toggle('solo', n === 0);
    }

    // ---------------------------------------------------------------- 프로필
    var pfTab = 'info';
    function openProfile() {
        $('pf-name').textContent = name('ai');
        $('pf-sub').textContent = profVal('ai_sub') || '';
        $('profile').hidden = false; $('pf-scroll').scrollTop = 0;
        paintAvatars(); renderProfileTab();
    }
    function closeProfile() { hideAnim($('profile')); }
    function josa(w, withJong, noJong) {
        var c = String(w || '').charCodeAt(String(w || '').length - 1);
        return (c >= 0xAC00 && c <= 0xD7A3 && (c - 0xAC00) % 28) ? withJong : noJong;
    }
    function dPlus(day) {
        var p = String(day || '').match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/); if (!p) return '';
        var a = new Date(+p[1], +p[2] - 1, +p[3]), t = new Date(); t.setHours(0, 0, 0, 0);
        return 'D+' + (Math.round((t - a) / 86400000) + 1);
    }
    function renderProfileTab() {
        document.querySelectorAll('#pf-tabs button').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-t') === pfTab); });
        var out = [];
        if (pfTab === 'info') {
            var rows = String(profVal('ai_info') || '').split('\n').map(function (l) { return l.trim(); }).filter(Boolean).map(function (l) {
                var i = l.search(/[:：]/);
                return i > 0 ? '<div class="pf-row"><span class="k">' + esc(l.slice(0, i).trim()) + '</span><span class="v">' + esc(l.slice(i + 1).trim()) + '</span></div>'
                    : '<div class="pf-row"><span class="v">' + esc(l) + '</span></div>';
            });
            if (rows.length) out.push('<div class="pf-card">' + rows.join('') + '</div>');
            var met = profVal('met_date'), dp = dPlus(met);
            var aiN = store.chat.filter(function (m) { return m.from === 'ai'; }).length, meN = store.chat.length - aiN;
            out.push('<div class="pf-card">'
                + (dp && profVal('pf_met_label') ? '<div class="pf-row line"><span class="v">' + esc(profVal('pf_met_label')) + '</span><span class="v d">' + dp + '</span></div>' : '')
                + (profVal('pf_msg_label') ? '<div class="pf-row line"><span class="v">' + esc(profVal('pf_msg_label')) + '</span><span class="v">' + store.chat.length + '</span></div>' : '')
                + (profVal('pf_letter_label') ? '<div class="pf-row line"><span class="v">' + esc(profVal('pf_letter_label')) + '</span><span class="v">' + Object.keys(store.letters || {}).length + '</span></div>' : '')
                + '</div>');
            out.push('<div class="pf-card" data-open-settings><div class="pf-row line"><span class="v" style="color:#0b84fe">설정 열기</span><span class="v" style="color:#c7c7cc">›</span></div></div>');
        } else if (pfTab === 'photos') {
            var imgs = store.chat.filter(function (m) { return m.img; }).reverse();
            out.push(imgs.length ? '<div class="pf-grid">' + imgs.map(function (m) { return '<div data-pimg="' + esc(m.img) + '" data-jump="' + esc(m.id) + '"></div>'; }).join('') + '</div>'
                : '<div class="empty">주고받은 사진이 없어요</div>');
        } else {
            var favs = store.chat.filter(function (m) { return m.fav; }).reverse();
            out.push(favs.length ? favs.map(function (m) { return resHTML(m); }).join('') : '<div class="empty">말풍선을 꾹 눌러 하트를 눌러 보세요</div>');
        }
        $('pf-body').innerHTML = out.join('');
        $('pf-body').querySelectorAll('[data-pimg]').forEach(function (el) {
            Core.imageURL(el.getAttribute('data-pimg')).then(function (u) { if (u) el.style.backgroundImage = 'url("' + u + '")'; }).catch(function () {});
        });
    }
    $('pf-tabs').addEventListener('click', function (e) { var b = e.target.closest('[data-t]'); if (b) { pfTab = b.getAttribute('data-t'); renderProfileTab(); } });
    $('pf-back').addEventListener('click', closeProfile);
    $('pf-edit').addEventListener('click', function () { closeProfile(); go('settings'); });
    $('pf-body').addEventListener('click', function (e) {
        if (e.target.closest('[data-open-settings]')) { closeProfile(); go('settings'); return; }
        var j = e.target.closest('[data-jump]'); if (j) { closeProfile(); jumpTo(j.getAttribute('data-jump')); }
    });
    document.querySelector('.pf-actions').addEventListener('click', function (e) {
        var b = e.target.closest('[data-pf]'); if (!b) return;
        var a = b.getAttribute('data-pf');
        if (a === 'call') openCall();
        else if (a === 'search') openSheet('검색', true);
        else if (a === 'favs') { pfTab = 'favs'; renderProfileTab(); }
        else { reload(false); }
    });
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible' && Core.token() && Core.keyText() && !running) reload(true); });

    // ---------------------------------------------------------------- 편지
    var letterWaiting = false, openDay = '', replyWaiting = false;
    function renderLetters() {
        var days = Object.keys(store.letters || {}).sort().reverse();
        $('btn-letter-today').hidden = !!store.letters[letterDay()] || letterWaiting;
        $('letter-writing').hidden = !letterWaiting;
        $('letter-list').innerHTML = days.length ? days.map(function (d) {
            var lt = store.letters[d], n = (lt.replies || []).length;
            return '<button class="letter-item" data-day="' + esc(d) + '"><div class="d">' + dayLabel(d) + '</div><div class="p">' + esc(lt.body || '') + '</div>'
                + (n ? '<div class="n">답장 ' + n + '</div>' : '') + '</button>';
        }).join('') : (letterWaiting ? '' : '<div class="empty">아직 편지가 없어요</div>');
    }
    $('letter-list').addEventListener('click', function (e) { var b = e.target.closest('[data-day]'); if (b) openLetter(b.getAttribute('data-day')); });
    onLongPress($('letter-list'), '[data-day]', function (el) { letterMenu(el.getAttribute('data-day')); });
    onLongPress($('letter-scroll'), '.paper', function () { letterMenu(openDay); });
    onLongPress($('letter-scroll'), '.reply', function (el) {
        var day = openDay, rid = el.getAttribute('data-rid'), lt = store.letters[day]; if (!lt) return;
        var r = (lt.replies || []).filter(function (x) { return x.id === rid; })[0]; if (!r) return;
        function save(fn, msg) {
            fn(r, lt); renderThread();
            Core.modifyJSON(CHAT, fallback(), function (d) { var L = d.letters && d.letters[day]; if (!L) return; var x = (L.replies || []).filter(function (y) { return y.id === rid; })[0]; if (x) fn(x, L); }, msg)
                .then(setStore).catch(function (e) { toast(errMsg(e)); });
        }
        menu([
            { label: '수정', fn: async function () {
                var v = await modal({ title: '답글 수정', input: true, value: r.text || '', ok: '저장' });
                if (v === null || v === r.text) return;
                save(function (x) { x.text = v; }, '답글 수정');
            } },
            { label: '복사', fn: function () { copy(r.text || ''); } },
            { label: '삭제', danger: true, fn: async function () {
                if (!(await confirmBox('이 답글을 지울까요?', '삭제'))) return;
                save(function (x, L) { L.replies = (L.replies || []).filter(function (y) { return y.id !== rid; }); }, '답글 삭제');
            } }
        ]);
    });

    function letterMenu(day) {
        var lt = store.letters[day]; if (!lt) return;
        menu([
            { label: '다시 쓰기', fn: async function () {
                if (!(await confirmBox('이 편지를 다시 쓸까요? 지금 편지는 바뀌어요.', '다시 쓰기'))) return;
                makeLetter(day, true);
            } },
            { label: '수정', fn: async function () {
                var v = await modal({ title: '편지 수정', input: true, value: lt.body || '', ok: '저장' });
                if (v === null || v === lt.body) return;
                lt.body = v; if (openDay === day) openLetter(day); else renderLetters();
                try { setStore(await Core.modifyJSON(CHAT, fallback(), function (d) { if (d.letters && d.letters[day]) d.letters[day].body = v; }, '편지 수정')); } catch (e) { toast(errMsg(e)); }
            } },
            { label: '복사', fn: function () { copy(lt.body || ''); } },
            { label: '삭제', danger: true, fn: async function () {
                if (!(await confirmBox('이 편지를 지울까요?', '삭제'))) return;
                try {
                    setStore(await Core.modifyJSON(CHAT, fallback(), function (d) { if (d.letters) delete d.letters[day]; }, '편지 삭제'));
                    go('letters');
                } catch (e) { toast(errMsg(e)); }
            } }
        ]);
    }
    $('btn-letter-today').addEventListener('click', function () { makeLetter(letterDay(), false); });
    async function makeLetter(day, force) {
        if (letterWaiting) return;
        letterWaiting = true; go('letters');
        var old = store.updated_at, r = 'failure';
        try { r = await Core.runAI('letter', force ? { date: day, force: 'true' } : { date: day }); } catch (e) { toast(errMsg(e)); }
        if (r === 'success') { try { setStore(await Core.reloadUntilChanged(CHAT, fallback(), old)); } catch (e) {} }
        else toast('편지를 못 받았어요. GitHub → Actions → ai 기록을 확인해 주세요', 4000);
        letterWaiting = false;
        if (tab === 'letters' && $('letter-view').hidden) renderLetters();
        else if (openDay === day && !$('letter-view').hidden) openLetter(day);
    }
    function openLetter(day) {
        var lt = store.letters[day]; if (!lt) return;
        openDay = day;
        showPage('letter-view'); $('tabs').hidden = false;
        $('letter-date').textContent = '';
        var dp = day.split('-'), an = String(name('ai')).replace(/[^\p{L}\p{N}\s]/gu, '').trim() || name('ai');
        var lines = String(lt.body || '').replace(/\r/g, '').trim().split('\n');
        var to = esc(name('me')) + '에게', from = esc(an) + ((an.slice(-1).charCodeAt(0) - 0xAC00) % 28 > 0 ? '이가' : '가');
        var sign = String(profVal('letter_sign') || PROFILE_DEF.letter_sign || '').trim();
        if (lines.length > 1 && lines[0].trim().length <= 20 && /(에게|께|에게로|아|야)[\s,.!~♡♥]*$/.test(lines[0].trim())) to = esc(lines.shift().trim());
        if (lines.length > 1 && lines[lines.length - 1].trim().length <= 16 && /^[—\-–~]|(가|이가|로부터|씀|보냄)[\s.!~♡♥]*$/.test(lines[lines.length - 1].trim())) lines.pop();   // 편지 끝 서명은 떼고, 서명 설정(없으면 '이름+가')으로
        if (sign) from = esc(sign);
        $('letter-body').innerHTML = '<div class="lt-date">' + dp[0] + '. ' + Number(dp[1]) + '. ' + Number(dp[2]) + '.</div>'
            + '<div class="lt-to">' + to + '</div>'
            + '<div class="lt-text">' + esc(lines.join('\n').trim()) + '</div>'
            + '<div class="lt-from">' + from + '</div>';
        renderThread();
        $('letter-scroll').scrollTop = 0;
    }
    function renderThread() {
        var lt = store.letters[openDay]; if (!lt) return;
        var reps = lt.replies || [];
        $('letter-thread').innerHTML = reps.map(function (r) {
            return '<div class="reply ' + (r.from === 'me' ? 'me' : 'ai') + '" data-rid="' + esc(r.id || '') + '"><div class="who-s">' + esc(name(r.from)) + '</div><div class="rt">' + linkify(r.text) + '</div></div>';
        }).join('');
        var aiN = reps.filter(function (r) { return r.from === 'ai'; }).length;
        var limit = num(cfg.max_letter_replies, 5);
        var full = aiN >= limit;
        $('reply-form').hidden = full || replyWaiting;
        $('reply-limit').hidden = !full;
        $('letter-wait').hidden = !replyWaiting;
    }
    $('letter-back').addEventListener('click', function () { openDay = ''; go('letters'); });
    $('reply-input').addEventListener('input', function () { autoGrow(this, 200); });
    $('reply-form').addEventListener('submit', async function (e) {
        e.preventDefault();
        var text = $('reply-input').value.trim(); if (!text || replyWaiting) return;
        var day = openDay, item = { id: uid('r'), from: 'me', text: text, at: stamp() };
        replyWaiting = true;
        store.letters[day].replies = (store.letters[day].replies || []).concat([item]);
        $('reply-input').value = ''; renderThread();
        try {
            setStore(await Core.modifyJSON(CHAT, fallback(), function (d) {
                var lt = d.letters && d.letters[day]; if (!lt) return;
                lt.replies = lt.replies || [];
                if (!lt.replies.some(function (x) { return x.id === item.id; })) lt.replies.push(item);
            }, '편지 답장'));
        } catch (err) {
            replyWaiting = false; store.letters[day].replies = store.letters[day].replies.filter(function (x) { return x.id !== item.id; });
            $('reply-input').value = text; renderThread(); toast(errMsg(err)); return;
        }
        var old = store.updated_at, r = 'failure';
        try { r = await Core.runAI('reply', { date: day }); } catch (err) { toast(errMsg(err)); }
        if (r === 'success') { try { setStore(await Core.reloadUntilChanged(CHAT, fallback(), old)); } catch (err) {} }
        else toast('답글을 못 받았어요. GitHub → Actions → ai 기록을 확인해 주세요', 4000);
        replyWaiting = false;
        if (openDay === day) renderThread();
    });

    // ---------------------------------------------------------------- 설정
    var form = null;           // 화면에서 고치는 중인 설정 사본
    var PROMPTS = [
        ['character', '캐릭터 프롬프트', '성격·관계·말투·배경 등 전부', '', true],
        ['user', '나에 대해', '{ai}이(가) 알아야 할 내 정보', ''],
        ['examples', '말투 예시', '이런 식으로 말해요', ''],
        ['rules', '절대 규칙', '절대 하면 안 되는 것', ''],
        ['chat', '메시지 쓰는 법', '답장 규칙', '짧은 말풍선 1~3개. 메신저처럼 자연스럽게.'],
        ['letter', '편지 쓰는 법', '편지 규칙', '손편지. 500~900자. 오늘 나눈 이야기를 떠올리며.'],
        ['reply', '답글 쓰는 법', '편지 답글 규칙', '짧은 추신. 2~5문장.'],
        ['photo', '사진 규칙', '사진을 아예 안 보내게 하려면 "사진은 보내지 마."', '아주 가끔(대화 여러 번에 한 번 정도), 상황에 어울릴 때만 (사진: 설명) 형식으로 사진을 보낼 수 있어.']
    ];
    var THINK = [['off', '끄기'], ['low', '낮음'], ['medium', '보통'], ['high', '높음']];
    var PROFILE_DEF = {
        ai_sub: '',
        ai_info: '',
        met_date: '',
        pf_met_label: '우리가 만난 지',
        pf_msg_label: '주고받은 메시지',
        pf_letter_label: '받은 편지',
        letter_sign: '네 별',
        user_birthday: '',
        ai_birthday: ''
    };
    function profVal(k) { return (cfg && cfg[k] !== undefined) ? cfg[k] : PROFILE_DEF[k]; }
    function baseCfg() {
        var c = JSON.parse(JSON.stringify(cfg || {}));
        if (!cfgExists) { c.ai_name = c.ai_name || DEF_NAME.ai; c.user_name = c.user_name || DEF_NAME.user; }
        c.prompt = c.prompt || {}; c.models = c.models || { main: [], light: [] }; c.think = c.think || { chat: 'high', letter: 'high' };
        c.timezone = c.timezone || 'Asia/Seoul';
        Object.keys(PROFILE_DEF).forEach(function (k) { if (c[k] === undefined) c[k] = PROFILE_DEF[k]; });
        return c;
    }
    function dirty() { return !!form && (JSON.stringify(form) !== JSON.stringify(baseCfg()) || !cfgExists); }
    function updateSavebar() { $('savebar').hidden = !dirty(); }

    // "Gemini 3.5 Flash-Lite" 처럼 화면 이름을 넣어도 "gemini-3.5-flash-lite" 로
    function modelId(x) { return String(x || '').trim().replace(/^models\//i, '').toLowerCase().replace(/\s+/g, '-'); }
    function fieldHTML(key, label, desc, ph, big, val) {
        return '<div class="field"><label>' + esc(label) + '<span class="cnt" data-cnt="' + key + '">' + String(val || '').length + '자</span></label>'
            + (desc ? '<div class="desc">' + esc(desc) + '</div>' : '')
            + '<textarea data-p="' + key + '" class="' + (big ? 'big' : '') + '" placeholder="' + esc(ph || '') + '">' + esc(val || '') + '</textarea></div>';
    }
    function segHTML(key, val) {
        return '<div class="seg" data-seg="' + key + '">' + THINK.map(function (t) { return '<button type="button" data-v="' + t[0] + '" class="' + (val === t[0] ? 'on' : '') + '">' + t[1] + '</button>'; }).join('') + '</div>';
    }
    function numHTML(key, label, val, ph, step) {
        return '<div class="field"><label>' + esc(label) + '</label><input type="number" inputmode="decimal" data-n="' + key + '" value="' + esc(val == null ? '' : val) + '" placeholder="' + esc(ph) + '"' + (step ? ' step="' + step + '"' : '') + '></div>';
    }

    function renderSettings() {
        if (!form) form = baseCfg();
        var f = form, p = f.prompt;
        var memEvery = num(f.memory_every, 40);
        var upto = (store.memory && store.memory.upto) || '';
        var since = store.chat.filter(function (r) { return r.at > upto; }).length;
        var h = [];
        h.push('<div class="set-title">프로필</div><div class="card">'
            + '<div class="profile-row">' + avatarHTML('') + '<div class="row-btns"><button class="btn small" id="set-photo">프사 바꾸기</button>'
            + (f.ai_photo ? '<button class="btn small" id="set-photo-del">프사 지우기</button>' : '') + '</div><input type="file" id="set-photo-input" accept="image/*" hidden></div>'
            + '<div class="field"><label>AI 이름</label><input type="text" data-k="ai_name" value="' + esc(f.ai_name || '') + '"></div>'
            + '<div class="field"><label>나를 부를 이름</label><input type="text" data-k="user_name" value="' + esc(f.user_name || '') + '"></div>'
            + '<div class="field"><label>전화 화면 배경</label><div class="desc">비워 두면 아이폰처럼 어두운 회색이에요</div><div class="row-btns"><button class="btn small" id="set-callbg">사진 고르기</button>'
            + (f.call_bg ? '<button class="btn small" id="set-callbg-del">지우기</button>' : '') + '</div><input type="file" id="set-callbg-input" accept="image/*" hidden></div>'
            + '<div class="field"><label>프로필 한 줄</label><div class="desc">프로필 화면에서 이름 아래 작게</div><input type="text" data-k="ai_sub" value="' + esc(f.ai_sub || '') + '"></div>'
            + '<div class="field"><label>프로필 정보</label><div class="desc">한 줄에 하나씩 "이름: 내용"</div><textarea data-k="ai_info">' + esc(f.ai_info || '') + '</textarea></div>'
            + '<div class="field"><label>만난 날</label><div class="desc">예: 2026-06-15 · 프로필에 D+일수로 떠요</div><input type="text" data-k="met_date" value="' + esc(f.met_date || '') + '" placeholder="2026-06-15"></div>'
            + '<div class="field"><label>생일</label><div class="desc">예: 12-25 · 이날과 만난 지 100일·1주년마다 먼저 연락해요</div>'
            + '<input type="text" data-k="user_birthday" value="' + esc(f.user_birthday || '') + '" placeholder="내 생일" style="margin-bottom:6px">'
            + '<input type="text" data-k="ai_birthday" value="' + esc(f.ai_birthday || '') + '" placeholder="' + esc(name('ai')) + ' 생일"></div>'
            + '<div class="field"><label>프로필 숫자 칸 이름</label><div class="desc">비워 두면 그 줄은 안 보여요</div>'
            + '<input type="text" data-k="pf_met_label" value="' + esc(f.pf_met_label || '') + '" placeholder="만난 날 D+" style="margin-bottom:6px">'
            + '<input type="text" data-k="pf_msg_label" value="' + esc(f.pf_msg_label || '') + '" placeholder="메시지 수" style="margin-bottom:6px">'
            + '<input type="text" data-k="pf_letter_label" value="' + esc(f.pf_letter_label || '') + '" placeholder="편지 수"></div>'
            + '<div class="field"><label>편지 서명</label><div class="desc">편지 끝에 붙는 이름 · 비워 두면 AI 이름으로 (예: ' + esc(name('ai')) + '가)</div><input type="text" data-k="letter_sign" value="' + esc(f.letter_sign || '') + '" placeholder="' + esc(name('ai')) + '가"></div>'
            + '<div class="field"><label>시간대</label><div class="desc">기기 시간대와 같아야 해요</div><input type="text" data-k="timezone" value="' + esc(f.timezone || 'Asia/Seoul') + '"></div>'
            + '</div>');
        h.push('<div class="set-title">프롬프트</div><div class="card"><p class="hint" style="margin-top:0">{ai} {user}는 이름으로 바뀌어요</p>'
            + PROMPTS.map(function (x) { return fieldHTML(x[0], x[1], x[2], x[3], x[4], p[x[0]]); }).join('') + '</div>');
        h.push('<div class="set-title">AI</div><div class="card">'
            + '<div class="field"><label>편지용 모델</label><div class="desc">Google AI Studio의 모델 목록에서 이름을 복사해 넣으세요. 한 줄에 하나, 위에서부터 시도해요.</div>'
            + '<textarea data-m="main" placeholder="모델 이름">' + esc((f.models.main || []).join('\n')) + '</textarea></div>'
            + '<div class="field"><label>메시지용 모델</label><div class="desc">메시지·답글·기억 정리에 써요.</div>'
            + '<textarea data-m="light" placeholder="모델 이름">' + esc((f.models.light || []).join('\n')) + '</textarea></div>'
            + '<div class="field"><div class="lab">생각 단계 · 메시지</div><div class="desc">높을수록 깊지만 느리고 무료 한도를 빨리 써요</div>' + segHTML('chat', f.think.chat || 'high') + '</div>'
            + '<div class="field"><div class="lab">생각 단계 · 편지</div>' + segHTML('letter', f.think.letter || 'high') + '</div>'
            + numHTML('temperature', '창의성 (0~2)', f.temperature, '0.95', '0.05')
            + numHTML('max_bubbles', '말풍선 최대 개수 (1~8)', f.max_bubbles, '4')
            + '<div class="field"><div class="lab">말풍선 하나에 한 문장씩</div><div class="seg" data-bool="one_sentence"><button type="button" data-v="0" class="' + (f.one_sentence ? '' : 'on') + '">끄기</button><button type="button" data-v="1" class="' + (f.one_sentence ? 'on' : '') + '">켜기</button></div></div>'
            + numHTML('max_chat_replies_per_day', '하루 답장 한도', f.max_chat_replies_per_day, '60')
            + numHTML('nudge_per_day', '선톡 하루 최대 (0이면 끔)', f.nudge_per_day, '4')
            + numHTML('nudge_gap_min', '선톡 최소 간격 (마지막 대화 뒤 N분)', f.nudge_gap_min, '90')
            + numHTML('max_letter_replies', '편지 답글 한도', f.max_letter_replies, '5')
            + numHTML('memory_every', '기억 정리 주기 (메시지 N개마다)', f.memory_every, '40')
            + numHTML('memory_chars', '기억 길이 (자)', f.memory_chars, '600')
            + '<div class="inline">' + numHTML('history', '읽을 대화 (최근 N개)', f.history, '30') + numHTML('history_days', '읽을 대화 (N일)', f.history_days, '3') + '</div>'
            + '</div>');
        var vw = viewPrefs();
        h.push('<div class="set-title">화면 (이 기기)</div><div class="card">'
            + '<div class="field"><div class="lab">채팅 스타일</div><div class="seg" data-view="style">'
            + [['kakao', '카톡'], ['imessage', '아이메시지']].map(function (x) { return '<button type="button" data-v="' + x[0] + '" class="' + (vw.style === x[0] ? 'on' : '') + '">' + x[1] + '</button>'; }).join('') + '</div>'
            + (vw.style === 'imessage' ? '<div class="desc" style="margin-top:6px">아이메시지 스타일에서는 카톡 테마 파일이 적용되지 않아요</div>' : '') + '</div>'
            + (vw.style === 'imessage' ? '<div class="field"><div class="lab">내 말풍선 색</div><div class="inline"><div class="swatch" style="background:' + esc(vw.meBg) + '"></div><input type="text" data-vc="meBg" value="' + esc(vw.meBg) + '" placeholder="#0b84fe" autocapitalize="off"></div></div>'
                + '<div class="field"><div class="lab">내 글자 색</div><div class="inline"><div class="swatch" style="background:' + esc(vw.meFg) + '"></div><input type="text" data-vc="meFg" value="' + esc(vw.meFg) + '" placeholder="#ffffff" autocapitalize="off"></div></div>' : '')
            + (vw.style === 'imessage' ? '<div class="field"><div class="lab">가운데 시간 표시</div><div class="desc">날짜가 바뀌거나 1시간 넘게 쉬면 가운데 뜨는 시간</div><div class="seg" data-view="stamps">'
                + [['1', '켜기'], ['0', '끄기']].map(function (x) { return '<button type="button" data-v="' + x[0] + '" class="' + ((vw.stamps !== false) === (x[0] === '1') ? 'on' : '') + '">' + x[1] + '</button>'; }).join('') + '</div></div>' : '')
            + '<div class="field"><div class="lab">답장 부르기</div><div class="desc">마지막 메시지를 보내고 이만큼 기다린 뒤 답장해요. 그사이 글을 쓰고 있으면 더 기다려요. "직접"은 답장 받기 버튼을 눌렀을 때만</div><div class="seg" data-view="wait">'
            + [[4, '4초'], [10, '10초'], [20, '20초'], [0, '직접']].map(function (x) { return '<button type="button" data-v="' + x[0] + '" class="' + (Number(vw.wait === undefined ? 10 : vw.wait) === x[0] ? 'on' : '') + '">' + x[1] + '</button>'; }).join('') + '</div></div>'
            + '<div class="field"><div class="lab">읽음 표시</div><div class="desc">아이메시지는 "읽음·전달됨", 카톡은 노란 1</div><div class="seg" data-view="receipts">'
            + [['1', '켜기'], ['0', '끄기']].map(function (x) { return '<button type="button" data-v="' + x[0] + '" class="' + ((vw.receipts !== false) === (x[0] === '1') ? 'on' : '') + '">' + x[1] + '</button>'; }).join('') + '</div></div>'
            + '<div class="field"><div class="lab">효과</div><div class="desc">"생일 축하해"엔 풍선, "축하해"엔 색종이, "사랑해"엔 하트, "새해 복"엔 불꽃놀이, "메리 크리스마스"엔 축하, "퓨퓨"엔 레이저. 보내기 버튼을 꾹 누르면 효과를 골라 보낼 수 있어요</div><div class="seg" data-view="fx">'
            + [['1', '켜기'], ['0', '끄기']].map(function (x) { return '<button type="button" data-v="' + x[0] + '" class="' + ((vw.fx !== false) === (x[0] === '1') ? 'on' : '') + '">' + x[1] + '</button>'; }).join('') + '</div></div>'
            + '<div class="field"><div class="lab">말풍선 글자 크기</div><div class="stepper"><button type="button" id="fs-down">−</button><span>' + vw.fs + 'px</span><button type="button" id="fs-up">+</button></div></div>'
            + '<div class="field"><div class="lab">프로필 글자 크기</div><div class="stepper"><button type="button" id="pfz-down">−</button><span>' + vw.pfz + '%</span><button type="button" id="pfz-up">+</button></div></div>'
            + '<div class="field"><div class="lab">글자 굵기</div><div class="seg" data-view="fw">' + WEIGHTS.map(function (w) { return '<button type="button" data-v="' + w[0] + '" class="' + (vw.fw === w[0] ? 'on' : '') + '">' + w[1] + '</button>'; }).join('') + '</div>'
            + ((FONTS[vw.font] || {}).fixed ? '<div class="desc" style="margin-top:6px">이 글꼴은 굵기가 정해져 있어서 잘 안 바뀔 수 있어요</div>' : '') + '</div>'
            + '<div class="field"><div class="lab">글꼴</div><div class="seg wrap" data-view="font">' + Object.keys(FONTS).map(function (k) { return '<button type="button" data-v="' + k + '" class="' + (vw.font === k ? 'on' : '') + '">' + FONTS[k].label + '</button>'; }).join('') + '</div>'
            + '<div class="preview-bubble"' + (vw.style === 'imessage' ? ' style="background:' + esc(vw.meBg) + ';color:' + esc(vw.meFg) + ';border-radius:17px"' : '') + '>가나다라마바사</div></div>'
            + '</div>');
        var th = window.Theme && Theme.current();
        h.push('<div class="set-title">테마</div><div class="card">'
            + '<div class="kv"><span>지금 테마</span><span>' + esc(th ? th.name : '기본') + '</span></div>'
            + '<p class="hint">카카오톡 테마 파일(.ktheme)을 넣으면 채팅방 배경·말풍선·입력창이 바뀌어요. 이 기기에만 저장돼요.</p>'
            + '<div class="row-btns"><button class="btn small primary" id="theme-pick">테마 파일 넣기</button>'
            + (th ? '<button class="btn small" id="theme-reset">기본으로</button>' : '') + '</div>'
            + '<input type="file" id="theme-input" hidden></div>');
        h.push('<div class="set-title">기억</div><div class="card">'
            + '<div class="field"><label>지금 기억<span class="cnt">다음 정리까지 메시지 ' + Math.max(0, memEvery - since) + '개</span></label>'
            + '<textarea id="mem-text" class="big" placeholder="(아직 없음)">' + esc((store.memory && store.memory.summary) || '') + '</textarea></div>'
            + '<div class="row-btns"><button class="btn small primary" id="mem-save">기억 저장</button><button class="btn small" id="mem-run">지금 다시 정리</button></div>'
            + '<div class="mem-log">' + (store.memory_log || []).slice().reverse().map(function (x) {
                return '<details><summary>' + esc(String(x.at || '').slice(0, 16).replace('T', ' ')) + '</summary><pre>' + esc(x.summary || '') + '</pre></details>';
            }).join('') + '</div></div>');
        h.push('<div class="set-title">알림 (이 기기)</div><div class="card"><div class="kv"><span>지금 상태</span><span id="push-state">확인 중…</span></div>'
            + '<p class="hint">홈 화면에 추가한 앱에서만 켤 수 있어요 (사파리 공유 → 홈 화면에 추가). 답장과 선톡이 오면 말풍선 내용이 알림으로 와요.</p>'
            + '<div class="row-btns"><button class="btn small primary" id="push-on">알림 켜기</button><button class="btn small" id="push-test">시험 알림</button><button class="btn small" id="push-off">알림 끄기</button></div></div>');
        h.push('<div class="set-title">보관함</div><div class="card"><p class="hint" style="margin-top:0">지난달까지의 대화는 달마다 따로 보관돼요.</p><button class="btn small" id="arch-open">보관함 열기</button></div>');
        h.push('<div class="set-title">이 기기</div><div class="card">'
            + '<div class="kv"><span>저장소</span><span>' + esc(Core.repo()) + '</span></div>'
            + '<div class="kv"><span>GitHub 토큰</span><span>' + (Core.token() ? '들어 있음' : '없음') + '</span></div>'
            + '<div class="row-btns" style="margin:6px 0 12px"><button class="btn small" id="tok-change">토큰 바꾸기</button><button class="btn small" id="tok-del">토큰 지우기</button></div>'
            + '<div class="kv"><span>열쇠</span><span id="key-view">••••••••</span></div>'
            + '<div class="row-btns" style="margin:6px 0 12px"><button class="btn small" id="key-show">보기</button><button class="btn small" id="key-copy">복사</button><button class="btn small" id="key-change">바꾸기</button></div>'
            + '<a class="link" href="https://github.com/' + esc(Core.repo()) + '/actions" target="_blank" rel="noopener noreferrer">Actions 기록 열기 ›</a>'
            + '</div>');
        $('settings-scroll').innerHTML = h.join('');
        paintAvatars();
        $('settings-scroll').querySelectorAll('textarea').forEach(function (t) { autoGrow(t, 600); });
        pushState();
        updateSavebar();
    }

    var ss = $('settings-scroll');
    ss.addEventListener('input', function (e) {
        var t = e.target, f = form; if (!f) return;
        if (t.hasAttribute('data-vc')) {
            var vv = t.value.trim(); if (vv && vv[0] !== '#') vv = '#' + vv;
            if (hexOK(vv)) { var pv = viewPrefs(); pv[t.getAttribute('data-vc')] = vv; saveView(pv); t.previousElementSibling.style.background = vv; }
            return;
        }
        if (t.tagName === 'TEXTAREA') autoGrow(t, 600);
        if (t.hasAttribute('data-k')) f[t.getAttribute('data-k')] = t.value;
        else if (t.hasAttribute('data-p')) {
            var k = t.getAttribute('data-p'); f.prompt[k] = t.value;
            var c = ss.querySelector('[data-cnt="' + k + '"]'); if (c) c.textContent = t.value.length + '자';
        } else if (t.hasAttribute('data-m')) f.models[t.getAttribute('data-m')] = t.value.split('\n').map(modelId).filter(Boolean);
        else if (t.hasAttribute('data-n')) { var nk = t.getAttribute('data-n'); if (t.value === '') delete f[nk]; else f[nk] = Number(t.value); }
        else return;
        updateSavebar();
    });
    ss.addEventListener('click', async function (e) {
        var b = e.target.closest('button'); if (!b) return;
        var vseg = b.closest('[data-view]');
        if (vseg || b.id === 'fs-down' || b.id === 'fs-up' || b.id === 'pfz-down' || b.id === 'pfz-up') {
            var v = viewPrefs();
            if (b.id === 'fs-down') v.fs = Math.max(9, v.fs - 1);
            else if (b.id === 'fs-up') v.fs = Math.min(20, v.fs + 1);
            else if (b.id === 'pfz-down') v.pfz = Math.max(60, (v.pfz || 85) - 5);
            else if (b.id === 'pfz-up') v.pfz = Math.min(130, (v.pfz || 85) + 5);
            else if (vseg.getAttribute('data-view') === 'fw') v.fw = Number(b.getAttribute('data-v'));
            else if (vseg.getAttribute('data-view') === 'style') v.style = b.getAttribute('data-v');
            else if (vseg.getAttribute('data-view') === 'receipts') v.receipts = b.getAttribute('data-v') === '1';
            else if (vseg.getAttribute('data-view') === 'stamps') v.stamps = b.getAttribute('data-v') === '1';
            else if (vseg.getAttribute('data-view') === 'fx') { v.fx = b.getAttribute('data-v') === '1'; if (v.fx) setTimeout(function () { playFx('love'); }, 50); }
            else if (vseg.getAttribute('data-view') === 'wait') v.wait = Number(b.getAttribute('data-v'));
            else v.font = b.getAttribute('data-v');
            saveView(v);
            var y = ss.scrollTop; renderSettings(); ss.scrollTop = y;
            return;
        }
        var seg = b.closest('[data-seg]'), bool = b.closest('[data-bool]');
        if (seg) { form.think[seg.getAttribute('data-seg')] = b.getAttribute('data-v'); seg.querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x === b); }); updateSavebar(); return; }
        if (bool) { form[bool.getAttribute('data-bool')] = b.getAttribute('data-v') === '1'; bool.querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x === b); }); updateSavebar(); return; }
        switch (b.id) {
            case 'set-photo': $('set-photo-input').click(); break;
            case 'set-callbg': $('set-callbg-input').click(); break;
            case 'set-callbg-del': delete form.call_bg; renderSettings(); break;
            case 'set-photo-del': delete form.ai_photo; renderSettings(); break;
            case 'theme-pick': $('theme-input').click(); break;
            case 'theme-reset': await Theme.reset(); renderSettings(); toast('기본 테마로 돌아왔어요'); break;
            case 'mem-save': saveMemory(); break;
            case 'mem-run': runMemory(b); break;
            case 'arch-open': openArchive(); break;
            case 'tok-change': changeToken(); break;
            case 'tok-del':
                if (await confirmBox('이 기기의 토큰을 지울까요?', '지우기')) { Core.token(''); location.reload(); }
                break;
            case 'key-show': $('key-view').textContent = $('key-view').textContent.indexOf('•') === 0 ? Core.keyText() : '••••••••'; break;
            case 'key-copy': copy(Core.keyText()); break;
            case 'key-change': changeKey(); break;
            case 'push-on': pushOn(b); break;
            case 'push-off': pushOff(); break;
            case 'push-test': pushTest(b); break;
        }
    });
    ss.addEventListener('change', async function (e) {
        if (e.target.id === 'theme-input') {
            var tf = e.target.files && e.target.files[0]; e.target.value = '';
            if (!tf) return;
            toast('테마 입히는 중…', 8000);
            try { var t = await Theme.install(tf); renderSettings(); toast('"' + t.name + '" 테마를 입혔어요'); }
            catch (err) { toast(err.message || '테마를 못 읽었어요', 3500); }
            return;
        }
        if (e.target.id === 'set-callbg-input') {
            var cf = e.target.files && e.target.files[0]; e.target.value = '';
            if (!cf) return;
            toast('사진 올리는 중…', 8000);
            try { var cu = await Core.uploadImage(cf, 'profile'); form.call_bg = cu.path; renderSettings(); toast('저장을 눌러야 바뀌어요'); }
            catch (err) { toast(errMsg(err)); }
            return;
        }
        if (e.target.id !== 'set-photo-input') return;
        var f = e.target.files && e.target.files[0]; e.target.value = '';
        if (!f) return;
        toast('사진 올리는 중…', 8000);
        try { var up = await Core.uploadImage(f, 'profile'); form.ai_photo = up.path; renderSettings(); toast('저장을 눌러야 바뀌어요'); }
        catch (err) { toast(errMsg(err)); }
    });
    $('btn-revert').addEventListener('click', function () { form = null; renderSettings(); });
    $('btn-save').addEventListener('click', async function () {
        var f = form, base = baseCfg(), btn = this;
        if (!String(f.ai_name || '').trim() || !String(f.user_name || '').trim()) { toast('이름을 넣어 주세요'); return; }
        btn.disabled = true;
        try {
            var next = await Core.modifyJSON(CONFIG, {}, function (d) {
                Object.keys(f).forEach(function (k) {
                    if (k === 'prompt' || k === 'models' || k === 'think') {
                        d[k] = d[k] || {};
                        Object.keys(f[k]).forEach(function (s) { if (JSON.stringify(f[k][s]) !== JSON.stringify(base[k][s]) || !cfgExists) d[k][s] = f[k][s]; });
                    } else if (JSON.stringify(f[k]) !== JSON.stringify(base[k]) || !cfgExists) d[k] = f[k];
                });
                Object.keys(base).forEach(function (k) { if (!(k in f)) delete d[k]; });
                return d;
            }, '설정');
            cfg = next; cfgExists = true; form = null;
            renderSettings(); $('head-name').textContent = name('ai');
            toast('저장했어요');
        } catch (err) { toast(errMsg(err)); }
        btn.disabled = false;
    });
    async function saveMemory() {
        var v = $('mem-text').value;
        try {
            setStore(await Core.modifyJSON(CHAT, fallback(), function (d) {
                d.memory = Object.assign({}, d.memory || {}, { summary: v, edited: true });
            }, '기억 수정'));
            toast('기억을 저장했어요');
        } catch (e) { toast(errMsg(e)); }
    }
    async function runMemory(b) {
        b.disabled = true; b.textContent = '정리하는 중…';
        var old = store.updated_at, r = 'failure';
        try { r = await Core.runAI('memory'); } catch (e) { toast(errMsg(e)); }
        if (r === 'success') { try { setStore(await Core.reloadUntilChanged(CHAT, fallback(), old)); toast('기억을 다시 정리했어요'); } catch (e) {} }
        else toast('정리를 못 했어요. GitHub → Actions → ai 기록을 확인해 주세요', 4000);
        if (tab === 'settings') renderSettings();
    }
    async function openArchive() {
        openSheet('보관함', false);
        $('sheet-body').innerHTML = '<div class="empty">불러오는 중…</div>';
        try {
            var list = await Core.api('/contents/data/archive');
            var months = (list || []).map(function (x) { return x.name; }).filter(function (n) { return /^chat-\d{4}-\d{2}\.json$/.test(n); }).sort().reverse();
            $('sheet-body').innerHTML = months.length ? months.map(function (n) {
                var m = n.slice(5, 12);
                return '<button class="res" data-month="' + esc(n) + '"><div class="t">' + m.slice(0, 4) + '년 ' + Number(m.slice(5)) + '월</div></button>';
            }).join('') : '<div class="empty">아직 보관된 달이 없어요</div>';
        } catch (e) {
            $('sheet-body').innerHTML = '<div class="empty">' + (e.status === 404 ? '아직 보관된 달이 없어요' : esc(errMsg(e))) + '</div>';
        }
    }
    $('sheet-body').addEventListener('click', async function (e) {
        var b = e.target.closest('[data-month]'); if (!b) return;
        var n = b.getAttribute('data-month');
        $('sheet-title').textContent = n.slice(5, 9) + '년 ' + Number(n.slice(10, 12)) + '월';
        $('sheet-body').innerHTML = '<div class="empty">불러오는 중…</div>';
        try {
            var d = (await Core.readJSON('data/archive/' + n, { chat: [] })).data;
            var out = [], prevDay = '';
            (d.chat || []).forEach(function (m) {
                if (dayOf(m.at) !== prevDay) { prevDay = dayOf(m.at); out.push('<div class="day"><span style="background:#c5ccd4">' + dayLabel(prevDay) + '</span></div>'); }
                var t = m.img ? '(사진) ' + stripOOC(m.text) : (m.from === 'me' ? stripOOC(m.text) || 'OOC' : m.text);
                out.push('<div class="arch-row ' + (m.from === 'me' ? 'me' : 'ai') + '">' + (m.from === 'me' ? '<span class="tm">' + timeLabel(m.at) + '</span>' : '')
                    + '<div class="bubble">' + linkify(t) + '</div>' + (m.from === 'me' ? '' : '<span class="tm">' + timeLabel(m.at) + '</span>') + '</div>');
            });
            $('sheet-body').innerHTML = out.join('') || '<div class="empty">비어 있어요</div>';
        } catch (err) { $('sheet-body').innerHTML = '<div class="empty">' + esc(errMsg(err)) + '</div>'; }
    });
    async function changeToken() {
        var v = await modal({ title: '토큰 바꾸기', text: '새 GitHub 토큰을 붙여 넣어요.', input: true, ok: '확인' });
        if (!v || !v.trim()) return;
        var old = Core.token(); Core.token(v.trim());
        try { await Core.api(''); toast('토큰을 바꿨어요'); renderSettings(); }
        catch (e) { Core.token(old); toast('이 토큰으로는 저장소에 들어갈 수 없어요'); }
    }
    async function changeKey() {
        var v = await modal({ title: '열쇠 바꾸기', text: '처음에 만든 열쇠(VAULT_KEY와 같은 것)를 붙여 넣어요.', input: true, ok: '확인' });
        if (!v || !v.trim()) return;
        var old = Core.keyText(); Core.keyText(v.trim());
        try { await Core.readJSON(CONFIG, null); toast('열쇠를 바꿨어요'); await reload(true); renderSettings(); }
        catch (e) { Core.keyText(old); toast(e.code === 'badkey' ? '열쇠가 맞지 않아요' : errMsg(e)); }
    }

    // ---------------------------------------------------------------- 설치 마법사
    async function configExists() {
        var r = await Core.api('/contents/data/config.json', { raw: true });
        if (r.status === 404) return false;
        if (!r.ok) throw Object.assign(new Error('GitHub ' + r.status), { status: r.status });
        return true;
    }
    function startSetup() {
        showPage('setup');
        if (Core.token()) afterToken();
    }
    $('setup-token-save').addEventListener('click', async function () {
        var v = $('setup-token-input').value.trim(); if (!v) return;
        this.disabled = true;
        Core.token(v);
        try { await Core.api(''); $('setup-token-input').value = ''; afterToken(); }
        catch (e) { Core.token(''); toast(e.status === 404 || e.status === 401 || e.status === 403 ? '이 토큰으로는 ' + Core.repo() + ' 에 들어갈 수 없어요' : errMsg(e), 3500); }
        this.disabled = false;
    });
    async function afterToken() {
        $('setup-token').hidden = true; $('setup-key').hidden = false;
        var exists = false;
        try { exists = await configExists(); } catch (e) { toast(errMsg(e)); }
        $('setup-key-new').hidden = exists; $('setup-key-paste').hidden = !exists;
    }
    var newKeyText = '';
    $('setup-key-make').addEventListener('click', function () {
        newKeyText = Core.newKey();
        $('setup-key-text').textContent = newKeyText;
        $('setup-key-show').hidden = false; this.hidden = true; $('setup-key-have').hidden = true;
    });
    $('setup-key-copy').addEventListener('click', function () { copy(newKeyText); });
    $('setup-key-have').addEventListener('click', function () { $('setup-key-new').hidden = true; $('setup-key-paste').hidden = false; });
    $('setup-key-ok').addEventListener('change', function () { $('setup-key-done').disabled = !this.checked; });
    $('setup-key-done').addEventListener('click', async function () {
        Core.keyText(newKeyText); newKeyText = '';
        await start('settings');
        toast('이름·프롬프트·모델을 넣고 저장해 주세요', 3500);
    });
    $('setup-key-check').addEventListener('click', async function () {
        var v = $('setup-key-input').value.trim(); if (!v) return;
        Core.keyText(v);
        try { await Core.readJSON(CONFIG, null); $('setup-key-input').value = ''; start('chat'); }
        catch (e) { Core.keyText(''); toast(e.code === 'badkey' ? '열쇠가 맞지 않아요. 다시 확인해 주세요' : errMsg(e), 3000); }
    });

    // ---------------------------------------------------------------- 시작
    async function start(first) {
        try { await loadAll(); }
        catch (e) {
            toast(errMsg(e), 3500);
            if (e.code === 'badkey' || e.code === 'nokey') { Core.keyText(''); startSetup(); return; }
            if (e.code === 'notoken' || e.status === 401) { startSetup(); return; }
        }
        go(first || (cfgExists ? 'chat' : 'settings'));
        store.chat.forEach(function (m) { known[m.id] = 1; }); primed = true;
    }
    // ---------------------------------------------------------------- 알림 (웹 푸시)
    var PUSH = 'data/push.json';
    function standalone() { return navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches; }
    function pushOK() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('sw.js').catch(function () {});
        navigator.serviceWorker.addEventListener('message', function (e) { if (e.data && e.data.type === 'push') reload(true); });
    }
    async function pushState() {
        var el = $('push-state'); if (!el) return;
        if (!pushOK()) { el.textContent = standalone() ? '이 기기는 알림을 못 써요' : '홈 화면 앱에서 켤 수 있어요'; return; }
        try {
            var reg = await navigator.serviceWorker.ready, sub = await reg.pushManager.getSubscription();
            el.textContent = sub && Notification.permission === 'granted' ? '켜짐' : Notification.permission === 'denied' ? '막힘 (아이폰 설정에서 허용)' : '꺼짐';
        } catch (e) { el.textContent = '꺼짐'; }
    }
    async function newVapid() {
        var kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
        var pk = new Uint8Array(await crypto.subtle.exportKey('pkcs8', kp.privateKey));
        var pub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
        return {
            private_pem: '-----BEGIN PRIVATE KEY-----\n' + Core.b64(pk).match(/.{1,64}/g).join('\n') + '\n-----END PRIVATE KEY-----\n',
            public: Core.b64(pub).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
        };
    }
    async function pushOn(btn) {
        if (!pushOK()) { toast(standalone() ? '이 기기에서는 알림을 못 써요' : '사파리 공유 → 홈 화면에 추가한 앱에서 켜 주세요', 3500); return; }
        var perm = await Notification.requestPermission();     // 버튼 누른 바로 그때 물어야 함
        if (perm !== 'granted') { toast('알림이 허용되지 않았어요'); pushState(); return; }
        btn.disabled = true;
        try {
            var fresh = await newVapid();
            var pd = await Core.modifyJSON(PUSH, {}, function (d) { if (!d.vapid) d.vapid = fresh; d.subs = d.subs || []; return d; }, '알림 열쇠');
            var reg = await navigator.serviceWorker.ready;
            var old = await reg.pushManager.getSubscription();
            if (old) await old.unsubscribe();
            var sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Core.unb64(pd.vapid.public) });
            var sj = sub.toJSON();
            await Core.modifyJSON(PUSH, {}, function (d) {
                d.subs = (d.subs || []).filter(function (x) { return x.endpoint !== sj.endpoint && (!old || x.endpoint !== old.endpoint); });
                d.subs.push({ endpoint: sj.endpoint, keys: sj.keys, at: stamp() });
                return d;
            }, '알림 켜기');
            toast('알림을 켰어요');
        } catch (e) { toast(errMsg(e), 3500); }
        btn.disabled = false; pushState();
    }
    async function pushOff() {
        try {
            var reg = await navigator.serviceWorker.ready, sub = await reg.pushManager.getSubscription();
            if (sub) {
                var ep = sub.endpoint; await sub.unsubscribe();
                await Core.modifyJSON(PUSH, {}, function (d) { d.subs = (d.subs || []).filter(function (x) { return x.endpoint !== ep; }); return d; }, '알림 끄기');
            }
            toast('알림을 껐어요');
        } catch (e) { toast(errMsg(e)); }
        pushState();
    }
    async function pushTest(btn) {
        btn.disabled = true; toast('시험 알림 보내는 중… (30초쯤)', 4000);
        var r = 'failure';
        try { r = await Core.runAI('test'); } catch (e) { toast(errMsg(e)); }
        if (r !== 'success') toast('시험 알림을 못 보냈어요. Actions 기록을 확인해 주세요', 3500);
        btn.disabled = false;
    }

    if (window.Theme) Theme.load();
    if (!Core.token() || !Core.keyText()) startSetup();
    else start();
})();
