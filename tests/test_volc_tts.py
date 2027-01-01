# -*- coding: utf-8 -*-
# 语音合成表达力参数：内联情绪标签、context_texts、缓存键和失败回落。
import base64
import json
import os
import sys
import unittest
from unittest.mock import patch

_BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _BASE not in sys.path:
    sys.path.insert(0, _BASE)

from app import volc_tts  # noqa: E402


class _Resp:
    def __init__(self, status, text):
        self.status_code = status
        self.text = text

    def json(self):
        return {'code': 0}


def _ok(words=5, audio=b'ID3test'):
    line = {
        'data': base64.b64encode(audio).decode(),
        'usage': {'text_words': words},
    }
    return _Resp(200, json.dumps(line))


class TtsTest(unittest.TestCase):
    def setUp(self):
        volc_tts._cache.clear()
        volc_tts._cache_bytes = 0
        self.patches = [
            patch.object(volc_tts, 'volc_tts_key', return_value='test-key'),
            patch.object(volc_tts, 'volc_tts_resource', return_value='seed-tts-2.0'),
            patch.object(volc_tts, 'volc_tts_voice', return_value='test-voice'),
            patch.object(volc_tts, 'volc_tts_speed', return_value=1.0),
        ]
        for item in self.patches:
            item.start()

    def tearDown(self):
        for item in reversed(self.patches):
            item.stop()
        volc_tts._cache.clear()
        volc_tts._cache_bytes = 0

    def test_payload_contains_emotion_and_context(self):
        with patch.object(volc_tts._session, 'post', return_value=_ok()) as post:
            audio, words = volc_tts.synthesize(
                '你好', emotion='开心', intensity=4, context='像朋友私下聊天')

        self.assertEqual(audio, b'ID3test')
        self.assertEqual(words, 5)
        params = post.call_args.kwargs['json']['req_params']
        # 情绪走 audio_params；绝不能把标签拼进 text，否则会被当成正文读出来。
        self.assertEqual(params['text'], '你好')
        self.assertEqual(params['audio_params']['emotion'], 'happy')
        self.assertEqual(params['audio_params']['emotion_scale'], 4)
        self.assertEqual(json.loads(params['additions']),
                         {'context_texts': ['像朋友私下聊天']})

    def test_falls_back_when_expressive_params_are_rejected(self):
        responses = [_Resp(400, 'unsupported'), _ok()]
        with patch.object(volc_tts._session, 'post',
                          side_effect=responses) as post:
            audio, _words = volc_tts.synthesize(
                '你好', emotion='happy', context='聊天')

        self.assertEqual(audio, b'ID3test')
        self.assertEqual(post.call_count, 2)
        plain = post.call_args_list[1].kwargs['json']['req_params']
        self.assertEqual(plain['text'], '你好')
        self.assertNotIn('additions', plain)
        self.assertNotIn('emotion', plain['audio_params'])

    def test_unsupported_emotion_is_ignored(self):
        with patch.object(volc_tts._session, 'post', return_value=_ok()) as post:
            volc_tts.synthesize('你好', emotion='angry')

        params = post.call_args.kwargs['json']['req_params']
        self.assertEqual(params['text'], '你好')
        self.assertNotIn('additions', params)
        self.assertNotIn('emotion', params['audio_params'])

    def test_cache_key_varies_with_expression(self):
        happy = volc_tts._cache_key('你好', 'voice', 1.0, 'happy|3|')
        sad = volc_tts._cache_key('你好', 'voice', 1.0, 'sad|3|')
        self.assertNotEqual(happy, sad)


if __name__ == '__main__':
    unittest.main()
