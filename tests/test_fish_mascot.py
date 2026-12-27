# -*- coding: utf-8 -*-
"""大肥鱼精灵的静态检查：动作表、交互入口、模板缓存版本。"""
import os
import unittest

_BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _read(rel):
    with open(os.path.join(_BASE, rel), encoding='utf-8') as fh:
        return fh.read()


class FishMascotTest(unittest.TestCase):
    def test_actions_menu_and_public_api(self):
        js = _read(os.path.join('static', 'fish-mascot.js'))
        for key in ('bubbles', 'hearts', 'spin', 'sleep', 'water'):
            self.assertIn("key: '%s'" % key, js)
        self.assertIn('var HIDDEN_EVERYWHERE = true', js)
        self.assertIn('actionsMarkup()', js)
        self.assertIn("data-action=", js)
        self.assertIn('aria-haspopup="menu"', js)
        self.assertIn('play: runAction', js)
        self.assertIn('menu: toggleActions', js)
        self.assertIn('TBFishMascot', js)
        for marker in ('ctxMarkup()', 'data-ctx-action="hide"', '隐藏大肥鱼',
                       'contextmenu', 'openCtx', 'closeCtx', 'hideFish', 'showFish',
                       'tb-fish-ctx', '刷新页面后会重新出现'):
            self.assertIn(marker, js)
        for marker in ('fx-layer', 'fx-bubble', 'fmBubbleUp', 'fmHeartUp',
                       'fmDrop', 'fmZzz', 'fmSpark', 'fmSpin', 'fmSleepy',
                       'prefers-reduced-motion', 'clearFx', 'closeActions'):
            self.assertIn(marker, js)

    def test_action_panel_is_sibling_not_nested_button(self):
        js = _read(os.path.join('static', 'fish-mascot.js'))
        # 鱼本身是 <button>，动作面板必须挂在它后面；嵌套 button 会被浏览器拆开。
        self.assertIn("'</button>' + actionsMarkup()", js)
        self.assertNotIn('actionsMarkup() + \'</button>\'', js)

    def test_templates_load_versioned_mascot_script(self):
        template_dir = os.path.join(_BASE, 'templates')
        seen = 0
        for name in sorted(os.listdir(template_dir)):
            if not name.endswith('.html'):
                continue
            text = _read(os.path.join('templates', name))
            if '/static/fish-mascot.js' not in text:
                continue
            seen += 1
            unversioned = text.replace('/static/fish-mascot.js?v=4', '')
            self.assertNotIn('/static/fish-mascot.js', unversioned,
                             '%s 仍引用旧版大肥鱼脚本' % name)
        self.assertGreaterEqual(seen, 30)


if __name__ == '__main__':
    unittest.main()
