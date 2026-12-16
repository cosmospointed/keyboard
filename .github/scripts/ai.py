"""AI 캐릭터 메시지 · 편지 · 답글 · 기억 만들기 (GitHub Actions에서 실행)

  python ai.py chat   --out p.json                 # 내가 보낸 메시지에 답장
  python ai.py letter [--date D] [--force] --out p.json   # 오늘의 편지 (하루 한 통)
  python ai.py reply  --date D --out p.json        # 편지에 단 내 답장에 답글
  python ai.py memory --out p.json                 # 기억 지금 바로 다시 정리
  python ai.py apply  p.json                       # 만든 결과를 최신 data/chat.json 에 덧붙임 (두 번 해도 같음)

필요한 Secret: GEMINI_API_KEY (서브 키 GEMINI_API_KEY_2 ~ _4 는 있으면 한도 찰 때 차례로), VAULT_KEY
공개 저장소의 Actions 기록은 누구나 볼 수 있으니 대화 내용은 절대 print 하지 않음.
"""
import argparse
import base64
import json
import os
import random
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
STORE = 'data/chat.json'
CONFIG = 'data/config.json'
PUSH = 'data/push.json'          # 알림 받을 기기 목록 + 알림 서명 열쇠 (잠겨 있음)
ARCHIVE = 'data/archive/'
KEEP_DAYS = 90
TXT = 'ENC1.'

# ---------------------------------------------------------------- 암호화 (core.js 와 같은 방식)
#   파일 내용 = "ENC1." + base64( iv 12바이트 + AES-256-GCM 암호문 )


def _aes():
    k = ''.join((os.environ.get('VAULT_KEY') or '').split())
    if not k:
        sys.exit('VAULT_KEY 가 없어요. 저장소 Settings → Secrets and variables → Actions 에 넣어 주세요.')
    raw = base64.b64decode(k + '=' * (-len(k) % 4))
    if len(raw) != 32:
        sys.exit('VAULT_KEY 모양이 틀려요 (설정 화면에서 만든 열쇠를 그대로 넣어 주세요).')
    return AESGCM(raw)


def seal(data: bytes) -> str:
    iv = os.urandom(12)
    return TXT + base64.b64encode(iv + _aes().encrypt(iv, data, None)).decode()


def unseal(text: str) -> bytes:
    text = text.strip()
    if not text.startswith(TXT):
        return text.encode()          # 아직 안 잠긴 파일 (처음 한 번)
    raw = base64.b64decode(text[len(TXT):])
    return _aes().decrypt(raw[:12], raw[12:], None)


def path(p):
    return os.path.join(ROOT, p)


def load(p, fallback):
    try:
        with open(path(p), encoding='utf-8') as f:
            return json.loads(unseal(f.read()).decode('utf-8'))
    except FileNotFoundError:
        return fallback


def write(p, data):
    os.makedirs(os.path.dirname(path(p)), exist_ok=True)
    with open(path(p), 'w', encoding='utf-8') as f:
        f.write(seal(json.dumps(data, ensure_ascii=False, indent=1).encode('utf-8')))


def write_plain(p, data):        # 패치 파일 (러너 임시 폴더, 저장소에 안 올라감)
    with open(p, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False)


# ---------------------------------------------------------------- 시간
TZ = ZoneInfo('Asia/Seoul')
WEEK = '월화수목금토일'


def now():
    return datetime.now(TZ)


def stamp(t=None):
    return (t or now()).isoformat(timespec='seconds')


def new_id(prefix):
    return prefix + format(int(time.time() * 1000), 'x') + os.urandom(2).hex()


def letter_day(t=None):
    """새벽 5시 전은 아직 '어제' 밤"""
    return ((t or now()) - timedelta(hours=5)).strftime('%Y-%m-%d')


def date_label(day):
    d = datetime.strptime(day, '%Y-%m-%d')
    return f'{d.year}년 {d.month}월 {d.day}일 {WEEK[d.weekday()]}요일'


def clip(s, n):
    s = (s or '').strip()
    return s if len(s) <= n else s[:n] + '…'


# ---------------------------------------------------------------- 기념일 (만난 날·생일)
def _md(v):
    """'12-25', '1225', '12월 25일', '2000-12-25' → (12, 25)"""
    n = re.findall(r'\d+', str(v or ''))
    if len(n) >= 3 and len(n[0]) == 4:
        n = n[1:]
    if len(n) == 1 and len(n[0]) in (3, 4):
        n = [n[0][:-2], n[0][-2:]]
    try:
        m, d = int(n[0]), int(n[1])
        return (m, d) if 1 <= m <= 12 and 1 <= d <= 31 else None
    except (IndexError, ValueError):
        return None


def occasion(cfg, day):
    """오늘이 특별한 날이면 설명 한 줄, 아니면 ''"""
    d = datetime.strptime(day, '%Y-%m-%d').date()
    out = []
    u, a = C(cfg, 'user_name'), C(cfg, 'ai_name')
    if _md(cfg.get('user_birthday')) == (d.month, d.day):
        out.append(fix_josa(f'오늘은 {u}의 생일'))
    if _md(cfg.get('ai_birthday')) == (d.month, d.day):
        out.append(f'오늘은 너({a})의 생일')
    m = re.match(r'^(\d{4})-(\d{1,2})-(\d{1,2})$', str(cfg.get('met_date') or '').strip())
    if m:
        try:
            met = datetime(int(m[1]), int(m[2]), int(m[3])).date()
        except ValueError:
            met = None
        if met and d > met:
            lab = str(cfg.get('pf_met_label') or '').strip() or '우리가 만난 지'
            dp = (d - met).days + 1
            if dp % 100 == 0:
                out.append(f'오늘은 {lab} {dp}일 되는 날')
            if (met.month, met.day) == (d.month, d.day):
                out.append(f'오늘은 {lab} {d.year - met.year}주년 되는 날')
    return ', '.join(out)


# ---------------------------------------------------------------- 설정 (data/config.json — 설정 화면에서 고침)
DEFAULTS = {
    'ai_name': 'AI', 'user_name': '나', 'timezone': 'Asia/Seoul',
    'prompt': {},
    'models': {'main': [], 'light': []},
    'think': {'chat': 'high', 'letter': 'high'},
    'temperature': 0.95,
    'max_bubbles': 4,
    'one_sentence': False,
    'max_chat_replies_per_day': 60,
    'max_letter_replies': 5,
    'memory_every': 40,
    'memory_chars': 600,
    'history': 30,
    'history_days': 3,
    'nudge_per_day': 4,             # 선톡 하루 최대 (0이면 끔)
    'nudge_gap_min': 90,            # 마지막 대화 뒤 최소 이만큼 지나야 선톡
}


def C(cfg, k):
    v = cfg.get(k)
    return DEFAULTS[k] if v in (None, '', []) else v


def P(cfg, k, d=''):
    return str((cfg.get('prompt') or {}).get(k) or d).strip()


def models(cfg, kind):
    m = (cfg.get('models') or {})
    out = [x.strip() for x in (m.get(kind) or []) + (m.get('light') if kind == 'main' else m.get('main') or []) if x and x.strip()]
    out = list(dict.fromkeys(out))
    if not out:
        sys.exit('설정 → AI 에 모델 이름을 한 줄 이상 넣어 주세요.')
    return out


def think(cfg, kind):
    v = str((cfg.get('think') or {}).get(kind) or 'high').lower()
    return v if v in ('off', 'low', 'medium', 'high') else 'high'


OOC = []
OOC_RE = re.compile(r'\*\s*OOC\s*[:：]\s*([\s\S]*?)\s*\*', re.I)

PROMPT_PARTS = [('character', ''), ('user', '{user}에 대해'), ('examples', '말투 예시'), ('rules', '절대 규칙')]


JOSA = [('이(가)', '이', '가'), ('은(는)', '은', '는'), ('을(를)', '을', '를'), ('와(과)', '과', '와'), ('아(야)', '아', '야')]


def fix_josa(s):
    """하루이(가) → 하루가, 지민이(가) → 지민이 (받침 따라)"""
    for pat, yes, no in JOSA:
        s = re.sub(r'([가-힣])' + re.escape(pat),
                   lambda m: m.group(1) + (yes if (ord(m.group(1)) - 0xAC00) % 28 else no), s)
    return s


def names(cfg, s):
    return fix_josa(s.replace('{ai}', C(cfg, 'ai_name')).replace('{user}', C(cfg, 'user_name')))


def system_prompt(cfg):
    parts = []
    for k, title in PROMPT_PARTS:
        v = P(cfg, k)
        if v:
            parts.append((names(cfg, title) + '\n' if title else '') + names(cfg, v))
    parts.append(names(cfg, '형식 규칙\n- 지금은 {ai}이(가) {user}와(과) 휴대폰 메신저로 대화하는 상황이야.\n'
                       '- 행동 묘사(*…*, (웃음) 같은 괄호)는 쓰지 말고, 실제로 보낼 말만 써.\n'
                       '- 아래 [대화] 안의 [시각] 표시는 참고용이야. 답에는 시각을 붙이지 마.'))
    if OOC:
        parts.append(names(cfg, '{user}의 지시 (OOC · 대화 밖에서 남긴 지시. 여기에 대답하거나 언급하지 말고, 모든 답에 그대로 따를 것. 서로 겹치면 나중 것 우선)\n')
                     + '\n'.join(f'- {t}' for t in OOC))
    return '\n\n'.join(parts)


# ---------------------------------------------------------------- Gemini 호출 (모델 차례로 · 키 차례로)
KEY_NAMES = ['GEMINI_API_KEY', 'GEMINI_API_KEY_2', 'GEMINI_API_KEY_3', 'GEMINI_API_KEY_4']
SAFETY = [{'category': c, 'threshold': 'BLOCK_ONLY_HIGH'} for c in (
    'HARM_CATEGORY_HARASSMENT', 'HARM_CATEGORY_HATE_SPEECH', 'HARM_CATEGORY_DANGEROUS_CONTENT', 'HARM_CATEGORY_SEXUALLY_EXPLICIT')]
SPENT = set()
NO_THINK = set()


def api_keys():
    out = []
    for n in KEY_NAMES:
        k = os.environ.get(n, '').strip()
        if k and k not in [x for _, x in out]:
            out.append((n, k))
    if not out:
        sys.exit('GEMINI_API_KEY 가 없어요. 저장소 Settings → Secrets and variables → Actions 에 넣어 주세요.')
    return out


def gemini(model_list, system, prompt, max_tokens=4096, temperature=0.95, think_level='high', images=None):
    """위 모델부터 써 봄. 한도(429)면 다음 키, 모델 이름이 틀렸거나(404) 막히면 다음 모델"""
    if os.environ.get('AI_MOCK'):       # 테스트용: 실제 호출 없이
        return os.environ['AI_MOCK'], 'mock'
    keys = api_keys()
    body = {
        'systemInstruction': {'parts': [{'text': system}]},
        'contents': [{'role': 'user', 'parts': [{'text': prompt}] + [{'inlineData': {'mimeType': m, 'data': d}} for m, d in images or []]}],
        'generationConfig': {'temperature': temperature, 'maxOutputTokens': max_tokens},
        'safetySettings': SAFETY,
    }
    errors = []
    for model in model_list:
        skip = False
        body['generationConfig'].pop('thinkingConfig', None)
        if think_level != 'off' and model not in NO_THINK:
            body['generationConfig']['thinkingConfig'] = {'thinkingLevel': think_level}
        for name, key in keys:
            if skip:
                break
            if (name, model) in SPENT:
                continue
            for attempt in range(3):
                req = urllib.request.Request(
                    f'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent',
                    data=json.dumps(body).encode(), method='POST',
                    headers={'Content-Type': 'application/json', 'x-goog-api-key': key})
                try:
                    with urllib.request.urlopen(req, timeout=180) as r:
                        data = json.load(r)
                    cand = (data.get('candidates') or [{}])[0]
                    text = ''.join(p.get('text', '') for p in (cand.get('content') or {}).get('parts') or [] if not p.get('thought')).strip()
                    if text:
                        print(f'[모델] {model} · {name}')
                        return text, model
                    errors.append(f'{model} · {name}: 빈 응답 ({cand.get("finishReason") or data.get("promptFeedback")})')
                    skip = True
                    break
                except urllib.error.HTTPError as e:
                    msg = e.read().decode(errors='replace')[:300]
                    errors.append(f'{model} · {name}: HTTP {e.code} {msg}')
                    if e.code == 400 and 'thinkingConfig' in body['generationConfig'] and 'think' in msg.lower():
                        del body['generationConfig']['thinkingConfig']      # 이 모델은 thinkingLevel 을 모름 → 빼고 다시
                        NO_THINK.add(model)
                        continue
                    if e.code == 400 and 'api key' in msg.lower():
                        SPENT.add((name, model))
                        break
                    if e.code in (400, 404):
                        skip = True
                        break
                    if e.code == 429:
                        if attempt == 0 and 'per day' not in msg.lower() and 'PerDay' not in msg:
                            time.sleep(20)          # 분당 한도 → 잠깐 쉬고 한 번 더
                            continue
                        SPENT.add((name, model))
                        print(f'[한도] {name} · {model} → 다음 키')
                        break
                    if e.code in (500, 503) and attempt == 0:
                        time.sleep(8)
                        continue
                    if e.code in (500, 503):
                        skip = True
                        break
                    if e.code in (401, 403):
                        SPENT.add((name, model))
                    break
                except Exception as e:
                    errors.append(f'{model} · {name}: {type(e).__name__}')
                    break
    sys.exit('AI 호출 실패\n' + '\n'.join(errors))


# ---------------------------------------------------------------- 저장소 읽기
def load_store():
    s = load(STORE, {}) or {}
    s.setdefault('chat', [])
    s.setdefault('letters', {})
    s.setdefault('memory', {'summary': '', 'upto': ''})
    OOC[:] = [m.strip() for r in s['chat'] if r.get('from') == 'me'
              for m in OOC_RE.findall(str(r.get('text') or '')) if m.strip()]
    view = []                       # AI 에게 보여 줄 땐 OOC 를 뺀 대화 (지시만 있던 메시지는 없는 걸로)
    for r in s['chat']:
        t = re.sub(r'[ \t]{2,}', ' ', OOC_RE.sub(' ', str(r.get('text') or ''))).strip()
        if r.get('call') is not None:   # 통화 기록
            c = int(r.get('call') or 0)
            t = '(전화를 걸었다가 연결 전에 끊음)' if c < 0 else f'(같이 음성 통화를 했음 — {c // 60}분 {c % 60}초. 통화 내용은 기록에 없어)'
            view.append(dict(r, text=t, _call=True))
            continue
        if r.get('from') == 'me' and not t and not r.get('img'):
            continue
        view.append(dict(r, text=t))
    s['view'] = view
    return s


def who(cfg, r):
    return C(cfg, 'ai_name') if r['from'] == 'ai' else C(cfg, 'user_name')


def history(store, cfg, n=None, days=None):
    n = n or int(C(cfg, 'history'))
    days = days if days is not None else float(C(cfg, 'history_days'))
    cut = (now() - timedelta(days=days)).isoformat()
    rows = [r for r in store['view'] if r['at'] >= cut][-n:]
    if not rows:                    # 며칠 쉬었다 와도 마지막 몇 마디는 보이게
        rows = store['view'][-6:]

    def line(r):
        t = f"[{r['at'][5:16].replace('T', ' ')}] {who(cfg, r)}: "
        tail = ''
        if r.get('react') and r['from'] == 'ai':
            tail = f"  ({C(cfg, 'user_name')}이(가) 이 말에 {r['react']} 반응을 남김)"
        elif r.get('ai_react') and r['from'] == 'me':
            tail = f"  (네가 이 말에 {r['ai_react']} 반응을 남김)"
        fx = {'balloon': '풍선', 'confetti': '색종이', 'love': '하트', 'fireworks': '불꽃놀이', 'celebration': '축하', 'lasers': '레이저',
              'echo': '에코', 'spotlight': '스포트라이트', 'slam': '쾅', 'loud': '크게', 'gentle': '살짝', 'ink': '투명 잉크'}
        if r.get('fx') or r.get('bfx'):
            tail += f"  ({fx.get(r.get('fx') or r.get('bfx'), '')} 효과로 보냄)"
        tail = fix_josa(tail)
        if r.get('img'):
            return t + f"(사진을 보냄{' — 아래 첨부' if r.get('_new') else ''}) {r.get('text') or ''}".rstrip() + tail
        return t + r['text'] + tail
    out = [(r['at'], line(r)) for r in rows]
    first = rows[0]['at'] if rows else ''
    for sc in store.get('scenes') or []:      # 상황 넘기기 (채팅방엔 안 보이고 AI 만 앎)
        if (sc.get('at') or '') >= first and sc.get('text'):
            out.append((sc['at'], f"[{sc['at'][5:16].replace('T', ' ')}] (장면 전환 — {sc['text']} "
                                  f"이 줄 앞의 상황은 끝났으니 이어 가거나 다시 꺼내지 마. 실제 시각과 상관없이 이야기는 여기서부터.)"))
    out.sort(key=lambda x: x[0])
    return '\n'.join(x[1] for x in out)


def memory(store):
    return store['memory'].get('summary') or '(아직 없음)'


# ---------------------------------------------------------------- 답을 말풍선으로
PHOTO = re.compile(r'\(\s*사진\s*[:：]\s*([^()]+?)\s*\)')
PHOTO_RULE = ('- 아주 가끔(대화 여러 번에 한 번 정도), 상황에 어울릴 때만 사진을 보낼 수 있어. '
              '그때는 말풍선 하나를 통째로 (사진: 무엇을 찍은 사진인지 짧은 설명) 형식으로 써. 괄호는 사진에만 써.')
SENT_END = re.compile(r'(?<=[.!?…~])\s+(?=\S)')


def clean(text):
    text = re.sub(r'\*[^*\n]+\*', '', text)
    lines = []
    for l in text.split('\n'):
        t = l.strip()
        if re.fullmatch(r'\([^()]*\)', t) and not PHOTO.fullmatch(t):
            continue
        t = re.sub(r'^\[[0-9: \-]+\]\s*', '', t)                      # [11-28 14:30] 같은 시각 표시
        lines.append(t)
    return '\n'.join(lines).strip()


def bubbles(cfg, text):
    limit = int(C(cfg, 'max_bubbles'))
    name = re.escape(C(cfg, 'ai_name'))
    text = PHOTO.sub(lambda m: f'\n(사진: {m.group(1).strip()})\n', clean(text))
    parts = []
    for p in re.split(r'\n+', text):
        p = re.sub(rf'^{name}\s*[:：]\s*', '', p.strip()).strip().strip('"“”').strip()
        if p:
            parts.append(p)
    if C(cfg, 'one_sentence'):      # 말풍선 하나에 한 문장
        out = []
        for p in parts:
            out += [p] if PHOTO.fullmatch(p) else [x.strip() for x in SENT_END.split(p) if x.strip()]
        parts = out
    while len(parts) > limit:       # 넘치면 뒤에서부터 옆 말풍선과 합침 (말이 잘리지 않게, 사진은 따로)
        i = next((i for i in range(len(parts) - 1, 0, -1)
                  if not PHOTO.fullmatch(parts[i]) and not PHOTO.fullmatch(parts[i - 1])), None)
        if i is None:
            parts = parts[:limit]
            break
        parts[i - 1:i + 1] = [parts[i - 1] + ' ' + parts[i]]
    return parts or ['…']


# ---------------------------------------------------------------- 내 메시지에 답장
def new_photos(store, pending):
    out = []
    for r in store['view']:
        if r.get('img') and r['id'] in pending:
            r['_new'] = True
            try:
                with open(path(r['img']), encoding='utf-8') as f:
                    out.append(('image/jpeg', base64.b64encode(unseal(f.read())).decode()))
            except OSError:
                print('[사진 못 읽음]')
    return out[-3:]


REACTS = ['❤️', '👍', '👎', '😂', '‼️', '❓']
REACT_RE = re.compile(r'\[\s*반응\s*[:：]\s*([^\]\s]+)\s*\]')


def take_react(text):
    """답 안의 [반응:❤️] 를 떼어 냄 → (이모지 또는 '', 남은 글)"""
    e = ''
    m = REACT_RE.search(text or '')
    if m:
        v = m.group(1).replace('\ufe0f', '')
        g = m.group(1).strip()
        e = next((r for r in REACTS if r.replace('\ufe0f', '') == v), '') or \
            (g if len(g) <= 8 and not re.search(r'[0-9A-Za-z가-힣ㄱ-ㅎㅏ-ㅣ]', g) else '')
    return e, REACT_RE.sub('', text or '').strip()


def make_chat(store, cfg):
    upto = store.get('answered_upto') or ''
    pending = [r for r in store['view'] if r['from'] == 'me' and r['at'] > upto and not r.get('_call')]
    reacts = [r for r in store['view'] if r['from'] == 'ai' and r.get('react') and (r.get('react_at') or '') > upto]
    if not pending and not reacts:
        print('답할 메시지가 없어요.')
        return None
    t = now()
    day = t.strftime('%Y-%m-%d')
    today = len({r['at'] for r in store['chat'] if r['from'] == 'ai' and r['at'][:10] == day})
    if today >= int(C(cfg, 'max_chat_replies_per_day')):
        print('오늘 답장 한도를 넘었어요.')
        return None
    imgs = new_photos(store, {r['id'] for r in pending})
    u = C(cfg, 'user_name')
    if pending:
        head = f"{u}이(가) 메시지를 보냈어. 이어서 답장해."
    else:
        rr = reacts[-1]
        head = (f"{u}이(가) 방금 네 말 \"{clip(rr.get('text') or '사진', 60)}\"에 {rr['react']} 반응을 남겼어 (말은 안 보냈어). "
                f"반응을 보고 자연스러우면 짧게 한마디 해 — 알아챘다는 티, 장난, 되묻기, 설렘 등 상황과 반응 종류에 맞게. "
                f"굳이 할 말이 없으면 '(패스)'라고만 써.")
    prompt = (fix_josa(f"지금은 {date_label(day)} {t.strftime('%H:%M')}. {head}\n\n") +
              f"# 기억 (지금까지 알게 된 것)\n{memory(store)}\n\n"
              f"# 최근 편지\n{clip((store['letters'].get(max(store['letters'] or [''])) or {}).get('body'), 400) or '(없음)'}\n\n"
              f"# 대화 (마지막이 방금 온 메시지)\n{history(store, cfg)}\n\n"
              f"# 쓰는 법\n{names(cfg, P(cfg, 'chat', '짧은 말풍선 1~3개. 메신저처럼 자연스럽게.'))}\n"
              f"- 말풍선마다 줄을 바꿔. 메시지 본문만, 최대 {C(cfg, 'max_bubbles')}줄.\n"
              f"{names(cfg, P(cfg, 'photo', PHOTO_RULE))}")
    if imgs:
        prompt += fix_josa(f'\n- {u}이(가) 사진을 보냈어 (첨부). 사진을 직접 보고 그 내용에 맞게 반응해.')
    prompt += fix_josa(f"\n- 대화에 '(… 반응을 남김)'이 있으면 그건 말이 아니라 말풍선에 단 반응이야. 신경 쓰이면 자연스럽게 알아채도 돼."
                       + (f"\n- {u}의 방금 메시지에 반응을 달고 싶으면 (네 번에 한 번쯤만) 맨 첫 줄에 [반응:😂] 처럼 써. "
                          f"기본은 ❤️ 좋아·설렘 / 👍 알겠어·동의 / 👎 싫어·별로 / 😂 웃김 / ‼️ 놀람·강조 / ❓ 의아함이고, "
                          f"더 어울리면 다른 이모지 하나도 돼 (🥺 😭 🔥 😳 🙄 🫠 💀 👀 🥰 😤 등). "
                          f"하트만 쓰지 말고 말의 내용과 네 기분·성격에 맞는 걸 골라." if pending else ''))
    occ = occasion(cfg, day)
    if occ:
        prompt += f'\n- 참고: {occ}. 이미 그 얘기를 나눴다면 되풀이하지 마.'
    text, model = gemini(models(cfg, 'light'), system_prompt(cfg), prompt, temperature=float(C(cfg, 'temperature')),
                         think_level=think(cfg, 'chat'), images=imgs)
    react, text = take_react(text)
    if not pending:
        react = ''
    at = stamp()
    skip = not pending and (not text.strip() or re.fullmatch(r'[\s(（]*패스[\s)）.]*', text.strip()))
    patch = {'chat': [] if skip else [{'id': new_id('a'), 'from': 'ai', 'text': b, 'at': at, 'model': model} for b in bubbles(cfg, text)],
             'answered_upto': max([r['at'] for r in pending] + [r.get('react_at') or '' for r in reacts])}
    if skip:
        print('반응에는 따로 답하지 않았어요.')
        return patch
    if react:
        patch['react'] = {'id': pending[-1]['id'], 'e': react}
    mem = make_memory(store, cfg, extra_chat=patch['chat'])
    if mem:
        patch['memory'] = mem
    return patch


# ---------------------------------------------------------------- 선톡 (매시간 깨어나서 보낼지 말지 주사위)
def make_nudge(store, cfg, force=False):
    limit = int(C(cfg, 'nudge_per_day'))
    if limit <= 0:
        print('선톡이 꺼져 있어요.')
        return None
    t = now()
    day = t.strftime('%Y-%m-%d')
    sent = len({r['at'] for r in store['chat'] if r.get('nudge') and r['at'][:10] == day})
    occ = occasion(cfg, day)
    if occ and t.hour >= 9 and not any(r.get('occasion') == day for r in store['chat']):
        force = special = True          # 기념일엔 한 번은 꼭 먼저 연락 (한도·간격·확률 무시)
    else:
        special = False
    if sent >= limit and not force:
        print('오늘 선톡은 다 보냈어요.')
        return None
    upto = store.get('answered_upto') or ''
    if any(r['from'] == 'me' and r['at'] > upto and not r.get('_call') for r in store['view']):
        print('답장 기다리는 메시지가 있어서 건너뛰어요.')
        return None
    last = max([r['at'] for r in store['chat']] or [''])
    gap = (t - datetime.fromisoformat(last)).total_seconds() / 60 if last else 10 ** 6
    if gap < int(C(cfg, 'nudge_gap_min')) and not force:
        print(f'마지막 대화가 {int(gap)}분 전이라 건너뛰어요.')
        return None
    hours_left = max(1, 24 - t.hour)
    p = min(0.9, (limit - sent) / hours_left * (1.6 if gap > 360 else 1.0))
    if not force and random.random() > p:
        print(f'이번엔 안 보내요 (확률 {p:.2f}).')
        return None
    u = C(cfg, 'user_name')
    gl = f'{int(gap // 1440)}일' if gap >= 1440 else f'{int(gap // 60)}시간' if gap >= 60 else f'{int(gap)}분'
    prompt = (fix_josa(f"지금은 {date_label(day)} {t.strftime('%H:%M')}. 마지막 대화 뒤로 {gl}쯤 지났어. "
                       f"{u}이(가) 보낸 메시지는 없지만, 이번엔 네가 먼저 {u}에게 연락해.\n\n") +
              f"# 기억 (지금까지 알게 된 것)\n{memory(store)}\n\n"
              f"# 최근 편지\n{clip((store['letters'].get(max(store['letters'] or [''])) or {}).get('body'), 400) or '(없음)'}\n\n"
              f"# 대화 (마지막 대화가 끝난 뒤 시간이 지났음)\n{history(store, cfg)}\n\n"
              f"# 쓰는 법\n{names(cfg, P(cfg, 'chat', '짧은 말풍선 1~3개. 메신저처럼 자연스럽게.'))}\n"
              "- 먼저 연락하는 첫마디야. 지금 시각과 하루 흐름, 최근 대화를 자연스럽게 고려해. "
              "끝난 대화를 억지로 이어 가지 말고, 안부·생각나서·지금 하는 일·약속 같은 계기로.\n"
              f"- 말풍선마다 줄을 바꿔. 메시지 본문만, 최대 {C(cfg, 'max_bubbles')}줄.")
    if special:
        prompt += f'\n- {occ}. 이걸 계기로 먼저 연락해. 오늘 이미 그 얘기를 했다면 다른 말로.'
    elif occ:
        prompt += f'\n- 참고: {occ}.'
    text, model = gemini(models(cfg, 'light'), system_prompt(cfg), prompt, temperature=float(C(cfg, 'temperature')),
                         think_level=think(cfg, 'chat'))
    at = stamp()
    extra = {'occasion': day} if special else {}
    return {'chat': [dict({'id': new_id('a'), 'from': 'ai', 'text': b, 'at': at, 'model': model, 'nudge': True}, **extra)
                     for b in bubbles(cfg, take_react(text)[1] or text)]}


# ---------------------------------------------------------------- 알림 보내기 (웹 푸시)
def send_push(cfg, rows=None, test=False):
    data = load(PUSH, None) or {}
    subs = data.get('subs') or []
    if not subs or not (data.get('vapid') or {}).get('private_pem'):
        print('알림 받을 기기가 없어요.')
        return
    if not rows and not test:
        return
    try:
        from pywebpush import webpush, WebPushException
        from py_vapid import Vapid
    except ImportError:
        print('[알림] pywebpush 가 없어요.')
        return
    v = Vapid.from_pem(data['vapid']['private_pem'].encode())
    if test:
        body = '알림이 잘 와요.'
    else:
        body = '\n'.join('사진' if PHOTO.fullmatch(r.get('text') or '') else (r.get('text') or '') for r in rows[:4])
    payload = json.dumps({'title': C(cfg, 'ai_name'), 'body': clip(body, 300), 'tag': 'chat'}, ensure_ascii=False)
    ok = 0
    for s in subs:
        try:
            webpush(subscription_info={'endpoint': s['endpoint'], 'keys': s['keys']}, data=payload,
                    vapid_private_key=v, vapid_claims={'sub': 'mailto:noreply@users.noreply.github.com'},
                    ttl=86400, headers={'Urgency': 'high'})
            ok += 1
        except WebPushException as e:
            print('[알림 실패]', getattr(getattr(e, 'response', None), 'status_code', '?'))
        except Exception as e:
            print('[알림 실패]', type(e).__name__)
    print(f'알림 {ok}/{len(subs)}개 보냄')


# ---------------------------------------------------------------- 편지 · 답글
def make_letter(store, cfg, day, force):
    if day in store['letters'] and not force:
        print('오늘 편지는 이미 있어요.')
        return None
    u = C(cfg, 'user_name')
    prev = sorted(k for k in store['letters'] if k < day)[-1:]
    prompt = (f"오늘은 {date_label(day)}. 하루를 마무리하며 {u}에게 오늘의 편지를 써 줘.\n\n"
              f"# 기억\n{memory(store)}\n\n"
              f"# 지난 편지 (같은 말 되풀이하지 않기)\n{''.join(clip(store['letters'][k]['body'], 500) for k in prev) or '(없음)'}\n\n"
              f"# 오늘 주고받은 메시지\n{history(store, cfg, n=40, days=1) or '(없음)'}\n\n"
              f"# 쓰는 법\n{names(cfg, P(cfg, 'letter', '손편지. 500~900자. 오늘 나눈 이야기를 떠올리며.'))}\n- 편지 본문만 출력."
              + (f"\n- 참고: {occasion(cfg, day)}." if occasion(cfg, day) else ''))
    body, model = gemini(models(cfg, 'main'), system_prompt(cfg), prompt, max_tokens=8192,
                         temperature=float(C(cfg, 'temperature')), think_level=think(cfg, 'letter'))
    body = re.sub(r'\*[^*\n]+\*', '', body).strip()
    patch = {'letter': {'date': day, 'body': body, 'at': stamp(), 'model': model, 'replies': []}, 'force': force}
    mem = make_memory(store, cfg, letter=(day, body))
    if mem:
        patch['memory'] = mem
    return patch


def make_reply(store, cfg, day):
    lt = store['letters'].get(day)
    if not lt:
        sys.exit('그 날 편지가 없어요.')
    reps = lt.get('replies') or []
    if not reps or reps[-1]['from'] != 'me':
        print('답할 답장이 없어요.')
        return None
    if sum(1 for r in reps if r['from'] == 'ai') >= int(C(cfg, 'max_letter_replies')):
        print('이 편지에는 답글을 더 달지 않아요.')
        return None
    thread = '\n'.join(f"{who(cfg, r)}: {r['text']}" for r in reps)
    prompt = (fix_josa(f"{date_label(day)}에 네가 쓴 편지와, {C(cfg, 'user_name')}이(가) 거기에 단 답장이야. 마지막 답장에 답글을 써.\n\n") +
              f"# 네 편지\n{lt['body']}\n\n# 답장\n{thread}\n\n"
              f"# 쓰는 법\n{names(cfg, P(cfg, 'reply', '짧은 추신. 2~5문장.'))}\n- 본문만.")
    text, model = gemini(models(cfg, 'light'), system_prompt(cfg), prompt,
                         temperature=float(C(cfg, 'temperature')), think_level=think(cfg, 'letter'))
    text = re.sub(r'\*[^*\n]+\*', '', text).strip()
    return {'reply': {'date': day, 'item': {'id': new_id('r'), 'from': 'ai', 'text': text, 'at': stamp(), 'model': model}}}


# ---------------------------------------------------------------- 기억 (메시지 N개마다 · 편지 쓸 때 · 버튼)
def make_memory(store, cfg, extra_chat=(), letter=None, force=False):
    m = store['memory']
    upto = m.get('upto') or ''
    rows = [r for r in store['view'] if r['at'] > upto] + list(extra_chat)
    if not force and len(rows) < int(C(cfg, 'memory_every')) and not letter:
        return None
    if not rows and not letter:
        return None
    convo = '\n'.join(f"[{r['at'][5:16].replace('T', ' ')}] {who(cfg, r)}: {r.get('text') or '(사진)'}" for r in rows[-200:])
    lt = f"\n\n# 오늘 쓴 편지\n{letter[1]}" if letter else ''
    u, a = C(cfg, 'user_name'), C(cfg, 'ai_name')
    prompt = (fix_josa(f"아래는 기존 기억과 그 뒤로 나눈 대화야. {a}이(가) {u}와(과) 대화할 때 참고할 기억을 ") +
              f"{C(cfg, 'memory_chars')}자 안쪽으로 다시 정리해 줘.\n"
              f"- {u}에 대해 새로 알게 된 사실, 요즘 상태, 약속·앞으로 있을 일(날짜 포함), 둘 사이에 있었던 중요한 일 위주.\n"
              "- 오래되고 덜 중요한 건 과감히 빼. 기존 기억에 사람이 직접 고친 내용은 존중해.\n"
              "- 짧은 문장 목록으로, 대화에 실제로 나온 것만. 지어내지 마.\n\n"
              f"# 기존 기억\n{m.get('summary') or '(없음)'}\n\n# 새 대화\n{convo or '(없음)'}{lt}")
    try:
        summary, _ = gemini(models(cfg, 'light'), '너는 대화 기록을 간결하게 정리하는 비서야.', prompt, temperature=0.3, think_level='low')
    except SystemExit:
        print('[기억 정리 건너뜀]')
        return None
    last = max([r['at'] for r in rows] or [upto])
    return {'summary': summary.strip(), 'upto': last, 'at': stamp()}


# ---------------------------------------------------------------- 결과 덧붙이기
def archive(chat):
    month = now().strftime('%Y-%m')
    by = {}
    for r in chat:
        if r['at'][:7] < month:
            by.setdefault(r['at'][:7], []).append(r)
    for mth, rows in by.items():
        f = f'{ARCHIVE}chat-{mth}.json'
        old = load(f, None) or {'month': mth, 'chat': []}
        have = {x.get('id'): x for x in old['chat']}
        changed = not os.path.exists(path(f))
        for r in rows:
            if have.get(r['id']) != r:
                have[r['id']] = r
                changed = True
        if changed:
            write(f, {'month': mth, 'chat': sorted(have.values(), key=lambda x: x.get('at', ''))})


def apply(store, patch):
    store.pop('view', None)
    ids = {r.get('id') for r in store['chat']}
    for r in patch.get('chat') or []:
        if r['id'] not in ids:
            store['chat'].append(r)
    rc = patch.get('react')
    if rc:
        for r in store['chat']:
            if r.get('id') == rc.get('id') and r.get('from') == 'me':
                r['ai_react'] = rc.get('e')
    if patch.get('answered_upto') and patch['answered_upto'] > (store.get('answered_upto') or ''):
        store['answered_upto'] = patch['answered_upto']
    lt = patch.get('letter')
    if lt and (lt['date'] not in store['letters'] or patch.get('force')):
        store['letters'][lt['date']] = lt
    rp = patch.get('reply')
    if rp and rp['date'] in store['letters']:
        reps = store['letters'][rp['date']].setdefault('replies', [])
        if rp['item']['id'] not in {x.get('id') for x in reps}:
            reps.append(rp['item'])
    if patch.get('memory'):
        old = store.get('memory') or {}
        if old.get('summary'):
            log = store.setdefault('memory_log', [])
            if not any(x.get('summary') == old['summary'] for x in log):
                log.append(old)
            store['memory_log'] = log[-40:]
        store['memory'] = patch['memory']
    archive(store['chat'])                       # 지난달까지 대화는 월별 기록으로 (지워지기 전에)
    cut = (now() - timedelta(days=KEEP_DAYS)).strftime('%Y-%m-%d')
    store['chat'] = sorted((r for r in store['chat'] if r['at'][:10] >= cut), key=lambda r: r['at'])
    store['updated_at'] = stamp()
    return store


def main():
    global TZ
    ap = argparse.ArgumentParser()
    ap.add_argument('mode', choices=['chat', 'letter', 'reply', 'memory', 'apply', 'nudge', 'test', 'push'])
    ap.add_argument('patch', nargs='?')
    ap.add_argument('--date', default='')
    ap.add_argument('--force', action='store_true')
    ap.add_argument('--out')
    a = ap.parse_args()
    cfg = load(CONFIG, None) or {}
    try:
        TZ = ZoneInfo(C(cfg, 'timezone'))
    except Exception:
        pass
    if a.mode == 'push':           # 저장한 뒤 새로 온 말풍선을 알림으로
        try:
            with open(a.patch, encoding='utf-8') as f:
                patch = json.load(f)
        except (OSError, TypeError):
            return
        send_push(cfg, rows=[r for r in (patch.get('chat') or []) if r.get('from') == 'ai'])
        return
    if a.mode == 'test':
        send_push(cfg, test=True)
        return
    if a.mode == 'apply':
        try:
            with open(a.patch, encoding='utf-8') as f:
                patch = json.load(f)
        except (OSError, TypeError):
            print('덧붙일 결과가 없어요.')
            return
        write(STORE, apply(load_store(), patch))
        print('저장했어요.')
        return
    if not cfg:
        sys.exit(f'{CONFIG} 를 읽지 못했어요. 사이트 설정에서 먼저 저장해 주세요.')
    store = load_store()
    if a.mode == 'chat':
        patch = make_chat(store, cfg)
    elif a.mode == 'letter':
        patch = make_letter(store, cfg, a.date or letter_day(), a.force)
    elif a.mode == 'reply':
        patch = make_reply(store, cfg, a.date or letter_day())
    elif a.mode == 'nudge':
        patch = make_nudge(store, cfg, force=a.force)
    else:
        mem = make_memory(store, cfg, force=True)
        patch = {'memory': mem} if mem else None
    if patch and a.out:
        write_plain(a.out, patch)
        print('만들었어요.')


if __name__ == '__main__':
    main()
