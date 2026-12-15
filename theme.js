/* ==========================================================================
   theme.js — 카카오톡 테마(.ktheme) 읽어서 채팅방에 입히기
   - .ktheme = zip (KakaoTalkTheme.css + Images/*.png)
   - 이 기기(IndexedDB)에만 저장. 저장소에는 안 올라감.
   ========================================================================== */
(function (g) {
    'use strict';
    var STORE = 'theme', KEY = 'current';
    var NS = (g.Core && Core.repo) ? String(Core.repo().split('/')[1] || '').toLowerCase() : '';
    var DB = 'clip-theme:' + NS, OLD_DB = 'clip-theme';   // 앱마다 따로
    var urls = [];

    // ---------------------------------------------------------------- IndexedDB
    function idb(name) {
        return new Promise(function (res, rej) {
            var r = indexedDB.open(name || DB, 1);
            r.onupgradeneeded = function () { r.result.createObjectStore(STORE); };
            r.onsuccess = function () { res(r.result); };
            r.onerror = function () { rej(r.error); };
        });
    }
    async function dbGet(name) {
        var db = await idb(name);
        return new Promise(function (res, rej) {
            var q = db.transaction(STORE).objectStore(STORE).get(KEY);
            q.onsuccess = function () { res(q.result || null); }; q.onerror = function () { rej(q.error); };
        });
    }
    async function dbPut(v) {
        var db = await idb();
        return new Promise(function (res, rej) {
            var t = db.transaction(STORE, 'readwrite');
            if (v) t.objectStore(STORE).put(v, KEY); else t.objectStore(STORE).delete(KEY);
            t.oncomplete = function () { res(); }; t.onerror = function () { rej(t.error); };
        });
    }

    // ---------------------------------------------------------------- zip 풀기
    async function unzip(buf) {
        var u8 = new Uint8Array(buf), dv = new DataView(buf), out = {};
        var eocd = -1;
        for (var i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
            if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
        }
        if (eocd < 0) throw new Error('테마 파일이 아니에요.');
        var n = dv.getUint16(eocd + 10, true), p = dv.getUint32(eocd + 16, true);
        var td = new TextDecoder();
        for (var k = 0; k < n; k++) {
            if (dv.getUint32(p, true) !== 0x02014b50) break;
            var method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
            var nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
            var off = dv.getUint32(p + 42, true);
            var name = td.decode(u8.subarray(p + 46, p + 46 + nlen));
            p += 46 + nlen + xlen + clen;
            if (/\/$/.test(name) || /(^|\/)(\.|__MACOSX)/.test(name)) continue;
            var lnlen = dv.getUint16(off + 26, true), lxlen = dv.getUint16(off + 28, true);
            var data = u8.subarray(off + 30 + lnlen + lxlen, off + 30 + lnlen + lxlen + csize);
            if (method === 0) out[name] = data;
            else if (method === 8) {
                if (typeof DecompressionStream === 'undefined') throw new Error('이 기기에서는 테마 파일을 못 열어요. (iOS 16.4 이상 필요)');
                var s = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
                out[name] = new Uint8Array(await new Response(s).arrayBuffer());
            }
        }
        return out;
    }

    // ---------------------------------------------------------------- CSS 읽기
    function parseCSS(text) {
        var blocks = {};
        text = text.replace(/\/\*[\s\S]*?\*\//g, '');
        var re = /([A-Za-z0-9\-]+)\s*\{([^}]*)\}/g, m;
        while ((m = re.exec(text))) {
            var props = {};
            m[2].split(';').forEach(function (line) {
                var i = line.indexOf(':'); if (i < 0) return;
                var k = line.slice(0, i).trim(), v = line.slice(i + 1).trim();
                if (k && v) props[k] = v;
            });
            blocks[m[1]] = props;
        }
        return blocks;
    }
    function color(v) { v = String(v || '').trim(); return /^#[0-9a-f]{3,8}$/i.test(v) ? v : ''; }
    function imgRef(v) {          // "'a.png' 22px 17px" → { name, caps:[22,17] }
        var m = /'([^']+)'(?:\s+(\d+)px\s+(\d+)px)?/.exec(String(v || ''));
        return m ? { name: m[1], caps: m[2] ? [Number(m[2]), Number(m[3])] : null } : null;
    }
    function insets(v) {          // top left bottom right
        var a = String(v || '').match(/\d+/g);
        return a && a.length === 4 ? a.map(Number) : null;
    }

    async function fromFile(file) {
        var files = await unzip(await file.arrayBuffer());
        var cssName = Object.keys(files).find(function (n) { return /KakaoTalkTheme\.css$/i.test(n); });
        if (!cssName) throw new Error('카톡 테마 파일이 아니에요.');
        var css = parseCSS(new TextDecoder().decode(files[cssName]));
        function pick(base) {     // @3x → @2x → 그냥
            if (!base) return null;
            var stem = base.replace(/\.png$/i, '');
            var tries = [[stem + '@3x.png', 3], [stem + '@2x.png', 2], [stem + '.png', 1]];
            for (var i = 0; i < tries.length; i++) {
                var hit = Object.keys(files).find(function (n) { return n.split('/').pop() === tries[i][0]; });
                if (hit) return { blob: new Blob([files[hit]], { type: 'image/png' }), scale: tries[i][1] };
            }
            return null;
        }
        async function bubble(style, key) {
            var r = imgRef(style[key]); if (!r) return null;
            var p = pick(r.name); if (!p) return null;
            var bmp = await createImageBitmap(p.blob);
            return { blob: p.blob, scale: p.scale, w: bmp.width, h: bmp.height, caps: r.caps || [Math.floor(bmp.width / p.scale / 2), Math.floor(bmp.height / p.scale / 2)] };
        }
        var man = css.ManifestStyle || {}, bg = css['BackgroundStyle-ChatRoom'] || {}, bar = css['InputBarStyle-Chat'] || {};
        var send = css['MessageCellStyle-Send'] || {}, recv = css['MessageCellStyle-Receive'] || {};
        var head = css['HeaderStyle-Main'] || {}, prof = css.DefaultProfileStyle || {};
        var bgRef = imgRef(bg['-ios-background-image']), profRef = imgRef(prof['-ios-profile-images']);
        var bgImg = bgRef && pick(bgRef.name), profImg = profRef && pick(profRef.name);
        return {
            name: String(man['-kakaotalk-theme-name'] || '').replace(/^'|'$/g, '') || file.name.replace(/\.ktheme$/i, ''),
            chatBg: color(bg['background-color']),
            chatBgImg: bgImg ? bgImg.blob : null,
            barBg: color(bar['background-color']),
            sendBg: color(bar['-ios-send-normal-background-color']),
            sendFg: color(bar['-ios-send-normal-foreground-color']),
            btnFg: color(bar['-ios-button-normal-foreground-color']),
            fieldBg: color(bar['-ios-button-normal-background-color']),
            fieldFg: color(bar['-ios-button-text-color']),
            headFg: color(head['-ios-text-color']),
            sendText: color(send['-ios-text-color']),
            recvText: color(recv['-ios-text-color']),
            send1: await bubble(send, '-ios-background-image'), send2: await bubble(send, '-ios-group-background-image'),
            recv1: await bubble(recv, '-ios-background-image'), recv2: await bubble(recv, '-ios-group-background-image'),
            sendIns: insets(send['-ios-title-edgeinsets']), send2Ins: insets(send['-ios-group-title-edgeinsets']),
            recvIns: insets(recv['-ios-title-edgeinsets']), recv2Ins: insets(recv['-ios-group-title-edgeinsets']),
            profile: profImg ? profImg.blob : null
        };
    }

    // ---------------------------------------------------------------- 입히기
    var current = null;
    function u(blob) { var x = URL.createObjectURL(blob); urls.push(x); return x; }
    // 말풍선 그림에서 실제로 보이는 부분(그림자·투명 여백 뺀)의 위·아래 여백 재기
    async function measure(b) {
        if (!b || b.vis) return;
        try {
            var bmp = await createImageBitmap(b.blob), c = document.createElement('canvas');
            c.width = bmp.width; c.height = bmp.height;
            var x = c.getContext('2d'); x.drawImage(bmp, 0, 0);
            var col = Math.min(bmp.width - 1, Math.round(b.caps[0] * b.scale + b.scale / 2));
            var a = x.getImageData(col, 0, 1, bmp.height).data, top = 0, bot = 0, i;
            for (i = 0; i < bmp.height; i++) if (a[i * 4 + 3] >= 200) { top = i; break; }
            for (i = bmp.height - 1; i >= 0; i--) if (a[i * 4 + 3] >= 200) { bot = bmp.height - 1 - i; break; }
            // 아래쪽 그림자는 불투명도가 낮은 경우가 많아서, 위·아래 색이 크게 다른 줄도 그림자로 본다
            var mid = Math.floor(bmp.height / 2), mr = a[mid * 4], mg = a[mid * 4 + 1], mb = a[mid * 4 + 2];
            function far(r) { return Math.abs(a[r * 4] - mr) + Math.abs(a[r * 4 + 1] - mg) + Math.abs(a[r * 4 + 2] - mb) > 60; }
            while (top < mid && far(top)) top++;
            while (bot < mid && far(bmp.height - 1 - bot)) bot++;
            b.vis = [top / b.scale, bot / b.scale];
        } catch (e) {}
    }
    function bubbleCSS(sel, b, ins, text) {
        if (!b) return text ? sel + '{color:' + text + '}' : '';
        var L = b.caps[0], T = b.caps[1], s = b.scale;
        var sl = L * s, st = T * s, sr = Math.max(0, b.w - sl - s), sb = Math.max(0, b.h - st - s);
        var wT = T, wR = sr / s, wB = sb / s, wL = L;
        var i = (ins || [10, 10, 8, 10]).slice();   // top left bottom right
        if (b.vis) {                      // 글자가 보이는 말풍선 한가운데 오게
            var g = Math.max(4, ((i[0] - b.vis[0]) + (i[2] - b.vis[1])) / 2);
            i[0] = Math.round(b.vis[0] + g); i[2] = Math.round(b.vis[1] + g);
        }
        return sel + '{background:none!important;border-radius:0!important;box-shadow:none;'
            + 'border-style:solid;border-color:transparent;border-width:' + i[0] + 'px ' + i[3] + 'px ' + i[2] + 'px ' + i[1] + 'px;padding:0;'
            + 'border-image-source:url("' + u(b.blob) + '");border-image-slice:' + st + ' ' + sr + ' ' + sb + ' ' + sl + ' fill;'
            + 'border-image-width:' + wT + 'px ' + wR + 'px ' + wB + 'px ' + wL + 'px;border-image-repeat:stretch;'
            + 'min-height:' + (wT + wB + 1) + 'px;min-width:' + (wL + wR + 1) + 'px;'
            + (text ? 'color:' + text + ';' : '') + '}';
    }
    async function apply(t) {
        if (t) for (var k of ['send1', 'send2', 'recv1', 'recv2']) await measure(t[k]);
        urls.forEach(function (x) { URL.revokeObjectURL(x); }); urls = [];
        var el = document.getElementById('theme-style');
        if (!el) { el = document.createElement('style'); el.id = 'theme-style'; document.head.appendChild(el); }
        current = t;
        document.getElementById('app').classList.toggle('themed', !!t);
        if (!t) { el.textContent = ''; return; }
        var c = [];
        var P = '#app.themed:not(.imsg) ';
        c.push(P + '#chat{' + (t.chatBg ? 'background-color:' + t.chatBg + ';' : '')
            + (t.chatBgImg ? 'background-image:url("' + u(t.chatBgImg) + '");background-size:cover;background-position:center top;' : '') + '}');
        c.push(P + '#chat .chat-head{background:transparent}');
        if (t.headFg) c.push([P + '#chat .chat-head', P + '#chat .chat-head .icon-btn', P + '.ai-col .nm', P + '.meta', P + '.more-btn'].join(',') + '{color:' + t.headFg + '}');
        if (t.barBg) c.push(P + '#chat .composer{background:' + t.barBg + '}');
        if (t.fieldBg) c.push(P + '#chat .composer .inwrap{background:' + t.fieldBg + '}');
        if (t.fieldFg) c.push(P + '#chat .composer textarea{color:' + t.fieldFg + '}');
        if (t.btnFg) c.push(P + '#chat .composer .plus{color:' + t.btnFg + '}');
        if (t.sendBg) c.push(P + '#chat .composer .send{background:' + t.sendBg + ';color:' + (t.sendFg || '#fff') + '}');
        c.push(bubbleCSS(P + '.row.me.first-me .bubble:not(.typing)', t.send1, t.sendIns, t.sendText));
        c.push(bubbleCSS(P + '.row.me:not(.first-me) .bubble:not(.typing)', t.send2 || t.send1, t.send2Ins || t.sendIns, t.sendText));
        c.push(bubbleCSS(P + '.row.ai.first .bubble', t.recv1, t.recvIns, t.recvText));
        c.push(bubbleCSS(P + '.row.ai:not(.first) .bubble', t.recv2 || t.recv1, t.recv2Ins || t.recvIns, t.recvText));
        if (t.profile) c.push(P + '.avatar.noimg{background-image:url("' + u(t.profile) + '");background-size:cover;color:transparent!important}');
        el.textContent = c.join('\n');
    }

    g.Theme = {
        load: async function () {
            try {
                var t = await dbGet();
                if (!t && !localStorage.getItem('clip_theme_moved:' + NS)) {      // 예전에 넣은 테마 한 번만 옮겨 오기
                    localStorage.setItem('clip_theme_moved:' + NS, '1');
                    t = await dbGet(OLD_DB); if (t) await dbPut(t);
                }
                await apply(t); return t;
            } catch (e) { return null; }
        },
        install: async function (file) { var t = await fromFile(file); await dbPut(t); await apply(t); return t; },
        reset: async function () { await dbPut(null); await apply(null); },
        current: function () { return current; }
    };
})(window);
