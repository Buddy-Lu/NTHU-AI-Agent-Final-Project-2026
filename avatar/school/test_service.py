"""Real HTTP contract checks, without importing Torch or allocating a GPU."""
import http.client
import io
import json
import os
import threading
import time
import unittest
import wave

if os.name != 'nt':
    from http.server import ThreadingHTTPServer
    from serve import Handler


@unittest.skipIf(os.name == 'nt', 'Linux-only school service uses fcntl')
class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.calls = []
        def generate(text, style):
            self.calls.append((text, style))
            buffer = io.BytesIO()
            with wave.open(buffer, 'wb') as audio:
                audio.setparams((1, 2, 24000, 0, 'NONE', 'not compressed'))
                audio.writeframes(b'\0\0'*2400)
            return buffer.getvalue()
        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.server.state = dict(token='test-only', mode='qwen', deadline=time.time()+60,
            gpu_uuid='GPU-test', generate=generate, clone_style_supported=True,
            speaker_sha256='test-checksum', activity=dict(active=False,last_finished=0),
            job_lock=threading.Lock())
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()

    def request(self, method, path, body=None, token='test-only'):
        connection = http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=3)
        connection.request(method,path,json.dumps(body) if body else None,
            {'Authorization':'Bearer '+token,'Content-Type':'application/json'})
        response = connection.getresponse()
        result = response.status, dict(response.getheaders()), response.read()
        connection.close()
        return result

    def test_style_reaches_generator_and_is_reported_to_transport(self):
        status, headers, data = self.request('POST','/synthesize',dict(text='Hello chat',style='angry and sharp'))
        self.assertEqual(status,200)
        self.assertEqual(self.calls,[('Hello chat','angry and sharp')])
        self.assertEqual(headers['X-Shiori-Clone-Style-Supported'],'true')
        self.assertEqual(data[:4],b'RIFF')
        health = json.loads(self.request('GET','/health')[2])
        self.assertTrue(health['clone_style_supported'])
        self.assertEqual(health['model'],'1.7B-CustomVoice')

    def test_invalid_style_or_voice_never_reaches_generator(self):
        for extra in ({'style':123},{'style':'x'*201},{'voice':'Vivian'}):
            self.assertEqual(self.request('POST','/synthesize',dict(text='Hello',**extra))[0],400)
        self.assertEqual(self.calls,[])

    def test_authentication_and_busy_guard(self):
        self.assertEqual(self.request('GET','/health',token='wrong')[0],401)
        self.server.state['job_lock'].acquire()
        try:
            self.assertEqual(self.request('POST','/synthesize',dict(text='Hello'))[0],429)
        finally:
            self.server.state['job_lock'].release()


if __name__ == '__main__':
    unittest.main()
