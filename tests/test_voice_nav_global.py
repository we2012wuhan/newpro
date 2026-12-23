# -*- coding: utf-8 -*-
"""全站语音导航的静态检查：公共脚本、模板覆盖与首页复用。"""
import os
import unittest

_BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _read(rel):
    with open(os.path.join(_BASE, rel), encoding='utf-8') as fh:
        return fh.read()


class VoiceNavGlobalTest(unittest.TestCase):
    def test_shared_script_exposes_public_api(self):
        js = _read(os.path.join('static', 'voice-nav.js'))
        for marker in ('/api/voice-nav', 'TBASR.bind', 'window.TBVoiceNav',
                       'handle', 'openNav', 'closeNav', 'toolVoice',
                       'tb-vn-btn', 'vnav-cand', 'voiceHint'):
            self.assertIn(marker, js)

    def test_mounts_into_existing_top_bars(self):
        js = _read(os.path.join('static', 'voice-nav.js'))
        for selector in ('.top-actions', '.head .sp', '.topbar-in',
                         '.masthead .wrap', 'header.top', 'header.head'):
            self.assertIn(selector, js)

    def test_asr_switches_options_per_button(self):
        js = _read(os.path.join('static', 'asr.js'))
        # 同一页面可能有页面麦克风和全站语音按钮，点哪个用哪个的回调。
        self.assertIn('_tbAsrOpts', js)
        self.assertIn('opts = btn._tbAsrOpts', js)

    def test_all_tool_pages_load_shared_voice_nav(self):
        template_dir = os.path.join(_BASE, 'templates')
        seen = 0
        for name in sorted(os.listdir(template_dir)):
            if not name.endswith('.html') or name == 'login.html':
                continue
            text = _read(os.path.join('templates', name))
            self.assertIn('/static/voice-nav.js?v=1', text, '%s 未加载语音导航' % name)
            self.assertIn('/static/asr.js', text, '%s 未加载语音识别' % name)
            seen += 1
        self.assertGreaterEqual(seen, 40)

    def test_home_reuses_shared_script_instead_of_inline_copy(self):
        home = _read(os.path.join('templates', 'home.html'))
        self.assertIn('<h3>思维导图助手</h3>', home)
        self.assertNotIn('<h3>学习模型助手</h3>', home)
        self.assertIn('id="toolVoice"', home)
        self.assertIn('/static/voice-nav.js?v=1', home)
        # 识别逻辑只保留一份，首页不再内联 fetch。
        self.assertNotIn("fetch('/api/voice-nav'", home)


if __name__ == '__main__':
    unittest.main()
