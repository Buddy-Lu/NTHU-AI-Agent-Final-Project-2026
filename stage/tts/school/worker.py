"""One request per process; close only the temporary terminal that this process created."""
import base64
import io
import json
import os
from pathlib import PurePosixPath
import re
import secrets
import sys
import time
from http.cookies import SimpleCookie
from urllib.parse import urlsplit
import wave
import zlib

import requests
import websocket


class ConnectionError(Exception):
    pass


def configuration(env):
    required = ['SCHOOL_HUB_URL', 'SCHOOL_TTS_USER', 'SCHOOL_TTS_PASSWORD', 'SCHOOL_TTS_DIR']
    if any(not env.get(key) for key in required):
        raise ConnectionError('Set SCHOOL_HUB_URL, SCHOOL_TTS_USER, SCHOOL_TTS_PASSWORD and SCHOOL_TTS_DIR in your private environment.')
    base = env['SCHOOL_HUB_URL'].rstrip('/')
    url = urlsplit(base)
    if url.scheme not in ('http', 'https') or not url.hostname or url.username or url.password or url.query or url.fragment or url.path not in ('', '/'):
        raise ConnectionError('SCHOOL_HUB_URL must be the JupyterHub origin, without credentials or a path.')
    username = env['SCHOOL_TTS_USER']
    folder = env['SCHOOL_TTS_DIR']
    if not re.fullmatch(r'[a-zA-Z0-9_-]+', username):
        raise ConnectionError('Invalid SCHOOL_TTS_USER.')
    if not folder or PurePosixPath(folder).is_absolute() or any(part in ('', '.', '..') for part in folder.split('/')) or '\\' in folder:
        raise ConnectionError('SCHOOL_TTS_DIR must be a relative folder under the account home.')
    port = int(env.get('SCHOOL_TTS_PORT', '8091'))
    if not 1024 <= port <= 65535:
        raise ConnectionError('SCHOOL_TTS_PORT must be between 1024 and 65535.')
    return base, username, env['SCHOOL_TTS_PASSWORD'], folder, port


def checked(response, action, statuses=(200,)):
    if response.status_code not in statuses:
        raise ConnectionError(f'{action} failed (HTTP {response.status_code}).')
    return response


class Hub:
    def __init__(self, base, username, password):
        self.base, self.http = base, requests.Session()
        self.http.headers['User-Agent'] = 'shiori-school-tts/1'
        page = checked(self.http.get(base + '/hub/login', timeout=15), 'Hub login page')
        token = re.search(r'name="_xsrf"\s+value="([^"]+)"', page.text)
        if not token:
            raise ConnectionError('Cannot read the JupyterHub login form.')
        checked(self.http.post(base + '/hub/login', data={
            'username': username, 'password': password, '_xsrf': token.group(1)
        }, allow_redirects=False, timeout=20), 'Hub login', (302, 303))
        user = checked(self.http.get(base + '/hub/api/user', timeout=15), 'Account verification').json()
        # Verify BEFORE creating a workspace or terminal; never reuse an unexpected account.
        if user.get('name') != username:
            raise ConnectionError('Authenticated account does not match SCHOOL_TTS_USER.')
        if not user.get('server'):
            raise ConnectionError('The Jupyter workspace is stopped. Start your group workspace in JupyterHub first; no GPU is needed.')
        if user.get('pending'):
            raise ConnectionError('The Jupyter workspace is still starting; retry when it is ready.')
        path = user['server']
        if not path.startswith('/user/' + username + '/') or '?' in path or '#' in path:
            raise ConnectionError('Unexpected Jupyter workspace path.')
        self.root = base + path.rstrip('/')
        checked(self.http.get(self.root + '/lab', timeout=20), 'Workspace authorization')

    def headers(self, url):
        cookies = SimpleCookie()
        cookies.load(self.http.prepare_request(requests.Request('GET', url)).headers.get('Cookie', ''))
        return {'X-XSRFToken': cookies['_xsrf'].value} if '_xsrf' in cookies else {}

    def relay(self, request, folder, port):
        marker = 'SHIORI_' + secrets.token_hex(16)
        # Run only a loopback HTTP request. Text/config are encoded as data, never interpolated into shell syntax.
        payload = base64.b64encode(json.dumps(dict(request=request, folder=folder, port=port)).encode()).decode()
        program = '''import base64,json,urllib.request,urllib.error
from pathlib import Path
cfg=json.loads(base64.b64decode(PAYLOAD))
try:
 token=(Path.home()/cfg['folder']/'service.token').read_text().strip()
 op=cfg['request']['op']
 data=json.dumps(cfg['request']).encode() if op=='synthesize' else None
 req=urllib.request.Request('http://127.0.0.1:'+str(cfg['port'])+('/synthesize' if data else '/health'),data=data,headers={'Authorization':'Bearer '+token,'Content-Type':'application/json'})
 with urllib.request.urlopen(req,timeout=150) as response:
  content=response.read(8*1024*1024+1)
  if len(content)>8*1024*1024: raise ValueError('Audio limit exceeded')
  if data:
   result={'ok':True,'audio':base64.b64encode(content).decode(),'mode':response.headers.get('X-Shiori-Mode'),'clone_style_supported':response.headers.get('X-Shiori-Clone-Style-Supported','false').lower()=='true','generation_ms':int(response.headers.get('X-Shiori-Generation-Ms','0'))}
  else: result=json.loads(content)
except FileNotFoundError: result={'ok':False,'error':'Remote service.token is missing; prepare the school TTS service first.'}
except urllib.error.HTTPError as error: result={'ok':False,'error':'Remote TTS returned HTTP '+str(error.code)+'. Check the service log.'}
except Exception: result={'ok':False,'error':'Cannot reach the loopback TTS service. Start it on an idle GPU, or explicitly start the CPU fixture for a connection test.'}
print(MARKER+' '+base64.b64encode(json.dumps(result).encode()).decode()+' END',flush=True)
'''.replace('PAYLOAD', repr(payload)).replace('MARKER', repr(marker))
        packed = base64.b64encode(zlib.compress(program.encode())).decode()
        # exec replaces our temporary shell; remote timeout also bounds work if the local client disappears.
        command = "stty -echo; exec timeout 170s python3 -u -c \"import base64,zlib;exec(zlib.decompress(base64.b64decode('" + packed + "')))\"\n"
        if len(command.encode()) > 3900:
            raise ConnectionError('Request is too long for the terminal transport; use a shorter sentence.')
        url, name, ws = self.root + '/api/terminals', None, None
        try:
            terminal = checked(self.http.post(url, json={}, headers=self.headers(url), timeout=15), 'Create temporary terminal').json()
            name = terminal['name']
            if not re.fullmatch(r'[A-Za-z0-9_-]+', name):
                raise ConnectionError('Unexpected terminal name.')
            terminal_url = self.root + '/terminals/websocket/' + name
            cookies = self.http.prepare_request(requests.Request('GET', terminal_url)).headers.get('Cookie', '')
            ws_url = ('wss' if self.base.startswith('https:') else 'ws') + terminal_url[terminal_url.index(':'):]
            ws = websocket.create_connection(ws_url, cookie=cookies, origin=self.base, timeout=3)
            ws.send(json.dumps(['stdin', command]))
            output, deadline = '', time.monotonic() + 175
            pattern = re.compile(re.escape(marker) + r' ([A-Za-z0-9+/=]+) END')
            while time.monotonic() < deadline:
                try:
                    message = json.loads(ws.recv())
                except websocket.WebSocketTimeoutException:
                    continue
                if message[0] != 'stdout':
                    continue
                output += message[1]
                if len(output) > 16 * 1024 * 1024:
                    raise ConnectionError('Remote response exceeds the audio limit.')
                match = pattern.search(output)
                if match:
                    return json.loads(base64.b64decode(match.group(1)))
            raise ConnectionError('Remote TTS request timed out.')
        finally:
            if ws:
                ws.close()
            if name and re.fullmatch(r'[A-Za-z0-9_-]+', name):
                checked(self.http.delete(url + '/' + name, headers=self.headers(url), timeout=10), 'Close temporary terminal', (204, 404))
            self.http.close()


def validate_request(request):
    if not isinstance(request, dict) or request.get('op') not in ('health', 'synthesize'):
        raise ConnectionError('Unknown school TTS operation.')
    if request['op'] == 'synthesize':
        text = request.get('text')
        if not isinstance(text, str) or not text.strip() or len(text) > 500:
            raise ConnectionError('Speech text must contain 1-500 characters.')
        if request.get('voice', 'shiori') != 'shiori':
            raise ConnectionError('The school service supports only voice=shiori.')
        if not isinstance(request.get('style', ''), str) or len(request.get('style', '')) > 200:
            raise ConnectionError('Invalid speech style.')


def validate_audio(result):
    if not result.get('ok') or 'audio' not in result:
        return result
    try:
        data = base64.b64decode(result['audio'], validate=True)
        with wave.open(io.BytesIO(data), 'rb') as audio:
            frames, channels, width, rate = audio.getnframes(), audio.getnchannels(), audio.getsampwidth(), audio.getframerate()
            if channels not in (1, 2) or width != 2 or rate <= 0 or not 0 < frames / rate <= 180:
                raise ValueError()
            if len(audio.readframes(frames)) != frames * channels * width:
                raise ValueError()
            result['ms'] = max(1, round(frames / rate * 1000))
    except Exception:
        raise ConnectionError('Remote TTS did not return a complete PCM16 WAV clip.') from None
    return result


def main():
    try:
        request = json.loads(sys.stdin.read(16385))
        validate_request(request)
        base, username, password, folder, port = configuration(os.environ)
        result = validate_audio(Hub(base, username, password).relay(request, folder, port))
    except ConnectionError as error:
        result = {'ok': False, 'error': str(error)}
    except Exception:
        # URLs, cookies, form bodies and passwords must never leak through an exception traceback.
        result = {'ok': False, 'error': 'School connection failed. Check the hub address, account, network and Python dependencies.'}
    print(json.dumps(result), flush=True)
    return 0 if result.get('ok') else 1


if __name__ == '__main__':
    sys.exit(main())
