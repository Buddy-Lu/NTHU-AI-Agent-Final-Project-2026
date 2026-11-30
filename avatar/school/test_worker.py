import base64
import io
import unittest
from unittest.mock import Mock, patch
import wave

from worker import ConnectionError, Hub, configuration, validate_audio, validate_request


def wav(frames=2400):
    buffer = io.BytesIO()
    with wave.open(buffer, 'wb') as audio:
        audio.setparams((1, 2, 24000, 0, 'NONE', 'not compressed'))
        audio.writeframes(b'\0\0' * frames)
    return buffer.getvalue()


class WorkerTests(unittest.TestCase):
    def setUp(self):
        self.env = dict(SCHOOL_HUB_URL='https://hub.example', SCHOOL_TTS_USER='group11',
                        SCHOOL_TTS_PASSWORD='test-only', SCHOOL_TTS_DIR='shiori')

    def test_credentials_required_without_an_account_default(self):
        with self.assertRaises(ConnectionError):
            configuration({})
        self.assertEqual(configuration(self.env)[1], 'group11')

    def test_rejects_path_traversal_and_credentials_in_url(self):
        for folder in ('../other', '/var/lib/other', 'x/../other', 'x\\other', './shiori'):
            with self.assertRaises(ConnectionError):
                configuration(dict(self.env, SCHOOL_TTS_DIR=folder))
        with self.assertRaises(ConnectionError):
            configuration(dict(self.env, SCHOOL_HUB_URL='https://user:secret@hub.example'))

    def test_rejects_invalid_requests_before_connecting(self):
        for request in ({'op': 'delete'}, {'op': 'synthesize', 'text': ''},
                        {'op': 'synthesize', 'text': 'hello', 'voice': 'Vivian'},
                        {'op': 'synthesize', 'text': 'a' * 501}):
            with self.assertRaises(ConnectionError):
                validate_request(request)

    def test_audio_duration_measured_from_complete_wav(self):
        result = validate_audio(dict(ok=True, audio=base64.b64encode(wav()).decode()))
        self.assertEqual(result['ms'], 100)
        for content in (b'not audio', wav()[:-2]):
            with self.assertRaises(ConnectionError):
                validate_audio(dict(ok=True, audio=base64.b64encode(content).decode()))

    def test_account_mismatch_creates_no_terminal_or_workspace(self):
        http = Mock()
        http.headers = {}
        http.get.side_effect = [Mock(status_code=200, text='<input name="_xsrf" value="test">'),
                                Mock(status_code=200, json=lambda: {'name': 'wrong-account'})]
        http.post.return_value = Mock(status_code=302)
        with patch('worker.requests.Session', return_value=http):
            with self.assertRaisesRegex(ConnectionError, 'does not match'):
                Hub('https://hub.example', 'group11', 'test-only')
        self.assertEqual(http.post.call_count, 1)  # Only the login, no server/terminal creation.

    def test_temporary_terminal_deleted_after_websocket_failure(self):
        hub = Hub.__new__(Hub)
        hub.root, hub.base = 'https://hub.example/user/group11', 'https://hub.example'
        hub.http = Mock()
        hub.http.post.return_value = Mock(status_code=200, json=lambda: {'name': 'test-terminal'})
        hub.http.delete.return_value = Mock(status_code=204)
        hub.http.prepare_request.return_value = Mock(headers={'Cookie': '_xsrf=test'})
        with patch('worker.websocket.create_connection', side_effect=RuntimeError('offline')):
            with self.assertRaises(RuntimeError):
                hub.relay({'op': 'health'}, 'shiori', 8091)
        self.assertEqual(hub.http.delete.call_args.args[0], hub.root + '/api/terminals/test-terminal')
        hub.http.close.assert_called_once()


if __name__ == '__main__':
    unittest.main()
