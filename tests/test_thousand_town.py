# -*- coding: utf-8 -*-
# 千人小镇：静态资源、首页入口、语音导航和登录门禁的回归测试。
import re
import sys
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app import auth  # noqa: E402

TOWN = ROOT / 'third_party' / 'thousand-town'


class TownStaticTest(unittest.TestCase):
    def setUp(self):
        app = FastAPI()

        @app.middleware('http')
        async def _user(request, call_next):
            request.state.user = 'u1'
            return await call_next(request)

        app.mount('/thousand-town', StaticFiles(directory=str(TOWN), html=True),
                  name='thousand-town')
        self.client = TestClient(app)

    def test_entry_page_has_toolbox_link_and_credit(self):
        response = self.client.get('/thousand-town/')
        self.assertEqual(response.status_code, 200)
        page = response.text
        self.assertIn('千人小镇', page)
        self.assertIn('返回工具箱', page)
        self.assertIn('CC BY 4.0', page)
        self.assertIn('YiHuiShiBY', page)
        self.assertNotIn('返回作品集', page)

    def test_required_assets_are_served(self):
        assets = (
            ('/thousand-town/style.css', 1000),
            ('/thousand-town/vendor/three.min.js', 500000),
            ('/thousand-town/vendor/p5.min.js', 500000),
            ('/thousand-town/assets/blender-landscape.js', 100000),
        )
        for path, minimum in assets:
            response = self.client.get(path)
            self.assertEqual(response.status_code, 200, path)
            self.assertGreaterEqual(len(response.content), minimum, path)

    def test_all_entry_scripts_are_served(self):
        page = (TOWN / 'index.html').read_text(encoding='utf-8')
        scripts = re.findall(r'<script[^>]+src="\./([^"?]+)', page)
        self.assertGreaterEqual(len(scripts), 30)
        for script in scripts:
            response = self.client.get('/thousand-town/' + script)
            self.assertEqual(response.status_code, 200, script)

    def test_subpages_are_served(self):
        for path in ('/thousand-town/atlas.html',
                     '/thousand-town/drone-show/gallery.html',
                     '/thousand-town/resident-character-admin.html'):
            response = self.client.get(path)
            self.assertEqual(response.status_code, 200, path)
            self.assertIn('千人小镇', response.text, path)

    def test_entry_page_has_no_external_scripts(self):
        page = (TOWN / 'index.html').read_text(encoding='utf-8')
        external = re.findall(r'<script[^>]+src="https?://', page, re.I)
        self.assertEqual(external, [])

    def test_no_default_external_fetch(self):
        for path in TOWN.glob('*.js'):
            if path.name.endswith('.min.js'):
                continue
            text = path.read_text(encoding='utf-8', errors='replace')
            self.assertNotIn("fetch('http", text, path.name)
            self.assertNotIn('fetch("http', text, path.name)
        sketch = (TOWN / 'sketch.js').read_text(encoding='utf-8')
        self.assertIn("let boardApi='';", sketch)
        self.assertIn("localStorage.getItem('town_board_api')", sketch)


class TownIntegrationTest(unittest.TestCase):
    def test_town_paths_are_not_public(self):
        for path in ('/thousand-town', '/thousand-town/',
                     '/thousand-town/vendor/three.min.js'):
            self.assertFalse(auth.is_public(path), path)

    def test_main_mount_requires_login(self):
        from app import main

        client = TestClient(main.app)
        for path in ('/thousand-town/', '/thousand-town/vendor/three.min.js'):
            response = client.get(path, follow_redirects=False)
            self.assertEqual(response.status_code, 303, path)
            self.assertTrue(response.headers['location'].startswith('/login?next='), path)

    def test_home_has_town_card(self):
        from app import main

        page = main._home_html('u1')
        self.assertIn('href="/thousand-town/"', page)
        self.assertIn('千人小镇', page)

    def test_voice_nav_opens_town(self):
        from app import voice_nav

        result = voice_nav.match('打开千人小镇')
        self.assertTrue(result['ok'], result)
        self.assertEqual(result['action'], 'open', result)
        self.assertEqual(result['path'], '/thousand-town/', result)


if __name__ == '__main__':
    unittest.main()
