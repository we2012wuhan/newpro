# -*- coding: utf-8 -*-
# 视频小工具的单元测试：存储、参数校验、ffmpeg argv、探测解析、接口隔离，
# 以及一个真实 ffmpeg 的集成测试（有 ffmpeg 才跑）。
import io
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

_BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _BASE not in sys.path:
    sys.path.insert(0, _BASE)

from app import storage  # noqa: E402
from app import video_tools as vt  # noqa: E402

_ENV_KEYS = ('TB_DB_PATH', 'VIDEO_DIR', 'VIDEO_FFMPEG', 'VIDEO_MAX_MB',
             'VIDEO_DAILY_JOBS', 'VIDEO_TTL_DAYS', 'VIDEO_MAX_ACTIVE',
             'VIDEO_MAX_UPLOADS', 'VIDEO_WAVE_MAX_SECONDS', 'PODCAST_FFMPEG')

_FAKE_MP4_HEAD = b'\x00\x00\x00\x18ftypisom' + b'\x00' * 64

_PROBE_STDERR = """ffmpeg version 7.1 Copyright (c) 2000-2024 the FFmpeg developers
Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'sample.mp4':
  Metadata:
    major_brand     : isom
  Duration: 00:01:02.50, start: 0.000000, bitrate: 1234 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive), 1920x1080 [SAR 1:1 DAR 16:9], 29.97 fps, 29.97 tbr, 30k tbn
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, stereo, fltp, 128 kb/s
"""


def _upload(**overrides):
    data = {
        'id': 7, 'user': 'u1', 'original_name': 'clip.mp4',
        'stored_name': 'source.mp4', 'size': 1024 * 1024,
        'duration': 120.0, 'width': 1920, 'height': 1080, 'fps': 30.0,
        'video_codec': 'h264', 'audio_codec': 'aac', 'has_audio': 1,
        'mime': 'video/mp4',
    }
    data.update(overrides)
    return data


def _audio_upload(**overrides):
    data = {
        'id': 8, 'user': 'u1', 'original_name': 'podcast.mp3',
        'stored_name': 'source.mp3', 'size': 512 * 1024,
        'duration': 180.0, 'width': 0, 'height': 0, 'fps': 0.0,
        'video_codec': '', 'audio_codec': 'mp3', 'has_audio': 1,
        'mime': 'audio/mpeg', 'probe': {'media': 'audio'},
        'created_at': '2026-11-28 10:00:00', 'last_used_at': '2026-11-28 10:00:00',
    }
    data.update(overrides)
    return data


class _EnvCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='tb-video-')
        self.old = {key: os.environ.get(key) for key in _ENV_KEYS}
        for key in _ENV_KEYS:
            os.environ.pop(key, None)
        os.environ['TB_DB_PATH'] = os.path.join(self.tmp, 'app.db')
        os.environ['VIDEO_DIR'] = os.path.join(self.tmp, 'video')
        storage._ready = False
        storage.connect().close()
        vt._encoder_cache['path'] = ''
        vt._encoder_cache['have'] = None

    def tearDown(self):
        storage._ready = False
        for key, value in self.old.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        shutil.rmtree(self.tmp, ignore_errors=True)


class StorageTest(_EnvCase):
    def _add_upload(self, user='u1', name='clip.mp4'):
        return storage.video_upload_add(user, name, 'source.mp4', 2048, {
            'duration': 12.5, 'width': 640, 'height': 360, 'fps': 24,
            'video_codec': 'h264', 'audio_codec': 'aac', 'has_audio': True,
            'mime': 'video/mp4',
        })

    def test_upload_add_get_list_and_isolation(self):
        row = self._add_upload()
        self.assertGreater(row['id'], 0)
        got = storage.video_upload_get('u1', row['id'])
        self.assertEqual(got['original_name'], 'clip.mp4')
        self.assertEqual(got['duration'], 12.5)
        self.assertEqual(got['has_audio'], 1)
        self.assertEqual(got['probe']['width'], 640)
        self.assertIsNone(storage.video_upload_get('u2', row['id']))
        self.assertEqual(storage.video_upload_count('u1'), 1)
        self.assertEqual(storage.video_upload_count('u2'), 0)
        self.assertEqual(storage.video_upload_list('u1')[0]['id'], row['id'])

    def test_job_claim_update_and_usage(self):
        row = self._add_upload()
        job = storage.video_job_add('u1', row['id'], 'clip',
                                    {'start': 0, 'end': 2, 'mode': 'fast'})
        self.assertIsNotNone(job)
        self.assertEqual(job['status'], 'queued')
        self.assertEqual(job['params']['end'], 2)
        self.assertIsNone(storage.video_job_add('u2', row['id'], 'clip', {}))
        self.assertEqual(storage.video_job_active_count('u1'), 1)
        self.assertEqual(storage.video_job_jobs_since('u1', '2000-01-01 00:00:00'), 1)

        claimed = storage.video_job_claim_next()
        self.assertEqual(claimed['id'], job['id'])
        self.assertEqual(claimed['status'], 'running')
        self.assertIsNone(storage.video_job_claim_next())

        storage.video_job_update(job['id'], {
            'status': 'succeeded', 'progress': 100,
            'outputs': [{'index': 1, 'name': 'clip.mp4'}],
            'bogus': 'ignored',
        })
        stored = storage.video_job_get('u1', job['id'])
        self.assertEqual(stored['status'], 'succeeded')
        self.assertEqual(stored['outputs'][0]['name'], 'clip.mp4')
        self.assertNotIn('bogus', stored)
        # 删除任务不返还当天额度。
        self.assertEqual(storage.video_job_delete_finished('u1', job['id']), 1)
        self.assertIsNone(storage.video_job_get('u1', job['id']))
        self.assertEqual(storage.video_job_jobs_since('u1', '2000-01-01 00:00:00'), 1)

    def test_running_job_cannot_be_deleted(self):
        row = self._add_upload()
        job = storage.video_job_add('u1', row['id'], 'gif', {})
        self.assertEqual(storage.video_job_delete_finished('u1', job['id']), 0)
        storage.video_job_claim_next()
        self.assertEqual(storage.video_job_delete_finished('u1', job['id']), 0)

    def test_upload_delete_busy_then_cascades(self):
        row = self._add_upload()
        job = storage.video_job_add('u1', row['id'], 'audio', {})
        busy = storage.video_upload_delete('u1', row['id'])
        self.assertEqual(busy['result'], 'busy')
        storage.video_job_update(job['id'], {'status': 'succeeded'})
        result = storage.video_upload_delete('u1', row['id'])
        self.assertEqual(result['result'], 'ok')
        self.assertEqual([j['id'] for j in result['jobs']], [job['id']])
        self.assertIsNone(storage.video_upload_get('u1', row['id']))
        self.assertIsNone(storage.video_job_get('u1', job['id']))
        self.assertEqual(storage.video_upload_delete('u1', row['id'])['result'],
                         'missing')
        self.assertEqual(storage.video_upload_delete('u2', row['id'])['result'],
                         'missing')
        # usage 行保留：删任务 / 素材都不返还额度。
        self.assertEqual(storage.video_job_jobs_since('u1', '2000-01-01 00:00:00'), 1)

    def test_recover_running_and_expiry(self):
        row = self._add_upload()
        job = storage.video_job_add('u1', row['id'], 'compress', {})
        storage.video_job_claim_next()
        self.assertEqual(storage.video_job_recover_running('重启中断'), 1)
        stored = storage.video_job_get('u1', job['id'])
        self.assertEqual(stored['status'], 'failed')
        self.assertIn('重启中断', stored['error'])

        conn = storage.connect()
        conn.execute('UPDATE video_jobs SET created_at = ? WHERE id = ?',
                     ('2000-01-01 00:00:00', job['id']))
        conn.execute('UPDATE video_uploads SET last_used_at = ? WHERE id = ?',
                     ('2000-01-01 00:00:00', row['id']))
        conn.commit()
        conn.close()
        self.assertEqual([j['id'] for j in storage.video_job_expired(
            'u1', '2001-01-01 00:00:00')], [job['id']])
        self.assertEqual([u['id'] for u in storage.video_upload_expired(
            'u1', '2001-01-01 00:00:00')], [row['id']])


class ParamsTest(unittest.TestCase):
    def test_clip(self):
        params = vt._clean_params('clip', {'start': '1', 'end': '8.5'},
                                  _upload(duration=10))
        self.assertEqual(params, {'start': 1.0, 'end': 8.5, 'mode': 'fast'})
        self.assertEqual(vt._clean_params('clip', {'start': 0, 'end': 99},
                                          _upload(duration=10))['end'], 10.0)
        for bad in ({'start': 5, 'end': 5}, {'start': -1, 'end': 3},
                    {'start': 0, 'end': 601}, {'start': 0}):
            with self.assertRaises(ValueError):
                vt._clean_params('clip', bad, _upload(duration=3600))
        with self.assertRaises(ValueError):
            vt._clean_params('clip', {'start': 0, 'end': 3, 'mode': 'x'},
                             _upload())

    def test_gif(self):
        params = vt._clean_params('gif', {'start': 1, 'duration': 4,
                                          'width': 640, 'fps': 12}, _upload())
        self.assertEqual(params, {'start': 1.0, 'duration': 4.0,
                                  'width': 640, 'fps': 12})
        with self.assertRaises(ValueError):
            vt._clean_params('gif', {'duration': 11}, _upload())
        with self.assertRaises(ValueError):
            vt._clean_params('gif', {'duration': 2, 'width': 720}, _upload())

    def test_audio(self):
        self.assertEqual(vt._clean_params('audio', {'format': 'WAV'}, _upload()),
                         {'format': 'wav'})
        with self.assertRaises(ValueError):
            vt._clean_params('audio', {'format': 'ogg'}, _upload())
        with self.assertRaises(ValueError):
            vt._clean_params('audio', {'format': 'mp3'}, _upload(has_audio=0))

    def test_frames(self):
        params = vt._clean_params('frames', {'times': '5, 1，5 2'}, _upload())
        self.assertEqual(params['times'], [1.0, 2.0, 5.0])
        params = vt._clean_params('frames', {'times': [1, '2.5']}, _upload())
        self.assertEqual(params['times'], [1.0, 2.5])
        with self.assertRaises(ValueError):
            vt._clean_params('frames', {'times': []}, _upload())
        with self.assertRaises(ValueError):
            vt._clean_params('frames', {'times': list(range(10))}, _upload())
        with self.assertRaises(ValueError):
            vt._clean_params('frames', {'times': [999]}, _upload())

    def test_contact_and_compress_limits(self):
        self.assertEqual(vt._clean_params('contact', {'grid': '4x4'}, _upload()),
                         {'grid': '4x4'})
        with self.assertRaises(ValueError):
            vt._clean_params('contact', {'grid': '5x5'}, _upload())
        with self.assertRaises(ValueError):
            vt._clean_params('contact', {}, _upload(duration=1801))
        params = vt._clean_params('compress', {'quality': 'small', 'cap': '1080'},
                                  _upload())
        self.assertEqual(params, {'quality': 'small', 'cap': 1080})
        with self.assertRaises(ValueError):
            vt._clean_params('compress', {'cap': 480}, _upload())
        with self.assertRaises(ValueError):
            vt._clean_params('compress', {}, _upload(duration=601))

    def test_wave(self):
        params = vt._clean_params('wave', {}, _audio_upload())
        self.assertEqual(params, {
            'ratio': '16:9', 'theme': 'gradient',
            'gradient': 'night', 'background': '',
        })
        name = 'a' * 32 + '.png'
        params = vt._clean_params('wave', {
            'ratio': '9:16', 'style': 'dots', 'color': 'teal',
            'theme': 'ai', 'background': name,
        }, _audio_upload(duration=30))
        self.assertEqual(params['theme'], 'ai')
        self.assertEqual(params['background'], name)
        self.assertNotIn('style', params)
        self.assertNotIn('color', params)
        with self.assertRaises(ValueError):
            vt._clean_params('wave', {}, _upload())
        with self.assertRaises(ValueError):
            vt._clean_params('wave', {}, _audio_upload(duration=601))
        for bad in ({'ratio': '4:3'},
                    {'theme': 'photo'}, {'gradient': 'rainbow'},
                    {'theme': 'ai'}, {'theme': 'ai', 'background': '../x.png'}):
            with self.assertRaises(ValueError):
                vt._clean_params('wave', bad, _audio_upload())
        with self.assertRaises(ValueError):
            vt._clean_params('clip', {'start': 0, 'end': 2}, _audio_upload())

    def test_unknown_kind(self):
        with self.assertRaises(ValueError):
            vt._clean_params('merge', {}, _upload())


class ProbeTest(unittest.TestCase):
    def test_parse_video_and_audio(self):
        info = vt._parse_probe_stderr(_PROBE_STDERR)
        self.assertEqual(info['duration'], 62.5)
        self.assertEqual((info['width'], info['height']), (1920, 1080))
        self.assertEqual(info['fps'], 29.97)
        self.assertEqual(info['video_codec'], 'h264')
        self.assertEqual(info['audio_codec'], 'aac')
        self.assertTrue(info['has_audio'])

    def test_parse_without_audio(self):
        text = _PROBE_STDERR.replace(
            '  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, stereo, fltp, 128 kb/s\n',
            '')
        info = vt._parse_probe_stderr(text)
        self.assertFalse(info['has_audio'])
        self.assertEqual(info['audio_codec'], '')

    def test_parse_malformed(self):
        info = vt._parse_probe_stderr('not a video at all')
        self.assertEqual(info['duration'], 0)
        self.assertEqual(info['width'], 0)
        self.assertEqual(info['video_codec'], '')

    def test_looks_like_video(self):
        self.assertTrue(vt._looks_like_video(_FAKE_MP4_HEAD))
        self.assertTrue(vt._looks_like_video(b'\x1aE\xdf\xa3' + b'\x00' * 30))
        self.assertTrue(vt._looks_like_video(b'RIFF\x10\x00\x00\x00AVI ' + b'\x00' * 20))
        self.assertFalse(vt._looks_like_video(b'hello world, not video'))
        self.assertFalse(vt._looks_like_video(b''))

    def test_looks_like_image(self):
        self.assertTrue(vt._looks_like_image(b'\xff\xd8\xff\xe0' + b'\x00' * 30))
        self.assertTrue(vt._looks_like_image(b'\x89PNG\r\n\x1a\n' + b'\x00' * 30))
        self.assertTrue(vt._looks_like_image(
            b'RIFF\x10\x00\x00\x00WEBP' + b'\x00' * 20))
        self.assertFalse(vt._looks_like_image(_FAKE_MP4_HEAD))
        self.assertFalse(vt._looks_like_image(b''))

    def test_upload_media_fallback(self):
        self.assertEqual(vt._upload_media(_audio_upload()), 'audio')
        self.assertEqual(vt._upload_media(_upload()), 'video')
        legacy = _upload(mime='audio/mpeg')
        self.assertEqual(vt._upload_media(legacy), 'audio')
        self.assertEqual(vt._upload_media(_upload(mime='image/png')), 'image')


class CommandTest(_EnvCase):
    def setUp(self):
        super().setUp()
        self.out = pathlib.Path(self.tmp, 'job')
        self.out.mkdir()
        self.src = pathlib.Path(self.tmp, 'source.mp4')
        self.src.write_bytes(_FAKE_MP4_HEAD)
        self.captured = []

    def _patch_run(self, writer=None):
        def fake(cmd, timeout=300):
            self.captured.append({'cmd': list(cmd), 'timeout': timeout})
            if writer:
                writer(cmd)
                return
            target = pathlib.Path(cmd[-1])
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(b'RESULT')
        return patch.object(vt, '_run', side_effect=fake)

    def test_clip_fast_copies_streams(self):
        with self._patch_run():
            outputs, note = vt._run_clip(self.src, self.out,
                                         {'start': 0.5, 'end': 2.0,
                                          'mode': 'fast'}, _upload())
        cmd = self.captured[0]['cmd']
        self.assertEqual(outputs[0]['name'], 'clip.mp4')
        self.assertEqual(note, '')
        self.assertIn('-ss', cmd)
        self.assertEqual(cmd[cmd.index('-ss') + 1], '0.500')
        self.assertEqual(cmd[cmd.index('-t') + 1], '1.500')
        self.assertIn('-c', cmd)
        self.assertEqual(cmd[cmd.index('-c') + 1], 'copy')
        self.assertIn('+faststart', cmd)
        self.assertFalse(any('libx264' in part for part in cmd))

    def test_clip_falls_back_to_precise(self):
        def writer(cmd):
            if 'copy' in cmd:
                raise vt.VideoError('copy not supported')
            pathlib.Path(cmd[-1]).write_bytes(b'RESULT')

        with self._patch_run(writer):
            outputs, note = vt._run_clip(self.src, self.out,
                                         {'start': 0, 'end': 1,
                                          'mode': 'fast'}, _upload())
        self.assertEqual(len(self.captured), 2)
        precise = self.captured[1]['cmd']
        self.assertIn('libx264', precise)
        self.assertIn('aac', precise)
        self.assertIn('自动改为精确重编码', note)
        self.assertEqual(outputs[0]['index'], 1)

    def test_gif_uses_palette_filter(self):
        with self._patch_run():
            outputs, _ = vt._run_gif(self.src, self.out,
                                     {'start': 0, 'duration': 2, 'width': 640,
                                      'fps': 15}, _upload())
        cmd = self.captured[0]['cmd']
        vf = cmd[cmd.index('-vf') + 1]
        self.assertIn('fps=15', vf)
        self.assertIn('scale=640:-1', vf)
        self.assertIn('palettegen', vf)
        self.assertIn('paletteuse', vf)
        self.assertIn('-an', cmd)
        self.assertEqual(outputs[0]['mime'], 'image/gif')

    def test_audio_formats(self):
        with self._patch_run():
            vt._run_audio(self.src, self.out, {'format': 'm4a'}, _upload())
        cmd = self.captured[0]['cmd']
        self.assertEqual(cmd[cmd.index('-c:a') + 1], 'copy')
        self.assertIn('audio.m4a', cmd[-1])

        self.captured.clear()
        with self._patch_run():
            vt._run_audio(self.src, self.out, {'format': 'mp3'},
                          _upload(audio_codec='opus'))
        cmd = self.captured[0]['cmd']
        self.assertEqual(cmd[cmd.index('-c:a') + 1], 'libmp3lame')
        self.assertEqual(cmd[cmd.index('-b:a') + 1], '128k')

        self.captured.clear()
        with self._patch_run():
            vt._run_audio(self.src, self.out, {'format': 'wav'}, _upload())
        cmd = self.captured[0]['cmd']
        self.assertEqual(cmd[cmd.index('-ac') + 1], '1')
        self.assertEqual(cmd[cmd.index('-ar') + 1], '16000')
        self.assertEqual(cmd[cmd.index('-c:a') + 1], 'pcm_s16le')

    def test_frames_and_zip(self):
        with self._patch_run():
            outputs, _ = vt._run_frames(self.src, self.out,
                                        {'times': [0.5, 1.5]}, _upload())
        self.assertEqual([item['name'] for item in outputs],
                         ['frame_01.jpg', 'frame_02.jpg', 'frames.zip'])
        self.assertEqual(len(self.captured), 2)
        for index, item in enumerate(self.captured, 1):
            self.assertEqual(item['cmd'][item['cmd'].index('-ss') + 1],
                             '%.3f' % (0.5 if index == 1 else 1.5))
            self.assertIn('-frames:v', item['cmd'])
        with zipfile.ZipFile(str(self.out / 'frames.zip')) as archive:
            names = archive.namelist()
        self.assertIn('frame_01.jpg', names)
        self.assertIn('README.txt', names)

    def test_frames_scale_only_for_large_sources(self):
        with self._patch_run():
            vt._run_frames(self.src, self.out, {'times': [0.5]},
                           _upload(width=1920))
        self.assertNotIn('-vf', self.captured[0]['cmd'])
        self.captured.clear()
        with self._patch_run():
            vt._run_frames(self.src, self.out, {'times': [0.5]},
                           _upload(width=3840))
        self.assertIn('-vf', self.captured[0]['cmd'])

    def test_contact_grid(self):
        with self._patch_run():
            outputs, _ = vt._run_contact(self.src, self.out, {'grid': '4x4'},
                                         _upload(duration=16))
        vf = self.captured[0]['cmd'][self.captured[0]['cmd'].index('-vf') + 1]
        self.assertIn('fps=1.000000', vf)
        self.assertIn('tile=4x4', vf)
        self.assertEqual(outputs[0]['name'], 'contact.jpg')

    def test_wave_gradient_argv(self):
        with self._patch_run():
            outputs, note = vt._run_wave(self.src, self.out, {
                'ratio': '1:1', 'theme': 'gradient',
                'gradient': 'forest', 'background': '',
            }, _audio_upload(duration=6))
        cmd = self.captured[0]['cmd']
        lavfi = cmd[cmd.index('-i') + 1] if '-i' in cmd else ''
        self.assertIn('-f', cmd)
        self.assertEqual(cmd[cmd.index('-f') + 1], 'lavfi')
        self.assertIn('gradients=s=1080x1080', lavfi)
        self.assertIn('c0=0x0b1f1a', lavfi)
        graph = cmd[cmd.index('-filter_complex') + 1]
        self.assertIn('[0:v]scale=1080:1080,setsar=1,format=yuv420p[v]', graph)
        self.assertNotIn('showwaves', graph)
        self.assertNotIn('drawbox', graph)
        self.assertNotIn('-loop', cmd)
        self.assertEqual(cmd[cmd.index('-t') + 1], '6.000')
        self.assertEqual(cmd[cmd.index('-map') + 1], '[v]')
        self.assertEqual(outputs[0]['name'], 'audio-video.mp4')
        self.assertEqual(outputs[0]['mime'], 'video/mp4')
        self.assertEqual(note, '')

    def test_wave_ai_background_and_missing_file(self):
        bg = pathlib.Path(self.tmp, 'bg.png')
        bg.write_bytes(b'PNG')
        with self._patch_run():
            vt._run_wave(self.src, self.out, {
                'ratio': '16:9', 'theme': 'ai', 'gradient': 'night',
                'background': 'x', 'backgroundPath': str(bg),
            }, _audio_upload(duration=4))
        cmd = self.captured[0]['cmd']
        self.assertEqual(cmd[cmd.index('-loop') + 1], '1')
        self.assertIn(str(bg), cmd)
        graph = cmd[cmd.index('-filter_complex') + 1]
        self.assertIn('force_original_aspect_ratio=increase', graph)
        self.assertIn('crop=1280:720', graph)
        self.assertIn('scale=out_range=tv', graph)
        self.assertNotIn('drawbox', graph)
        self.assertNotIn('showwaves', graph)
        with self.assertRaises(vt.VideoError):
            vt._run_wave(self.src, self.out, {
                'ratio': '16:9', 'theme': 'ai', 'gradient': 'night',
                'background': 'x',
                'backgroundPath': str(pathlib.Path(self.tmp, 'missing.png')),
            }, _audio_upload(duration=4))

    def test_compress_never_upscales(self):
        with self._patch_run():
            vt._run_compress(self.src, self.out,
                             {'quality': 'balanced', 'cap': 720},
                             _upload(height=1080))
        cmd = self.captured[0]['cmd']
        self.assertEqual(cmd[cmd.index('-crf') + 1], '24')
        self.assertEqual(cmd[cmd.index('-vf') + 1], 'scale=-2:720')
        self.assertEqual(cmd[cmd.index('-threads') + 1], '2')

        self.captured.clear()
        with self._patch_run():
            vt._run_compress(self.src, self.out,
                             {'quality': 'small', 'cap': 1080},
                             _upload(height=480))
        cmd = self.captured[0]['cmd']
        self.assertEqual(cmd[cmd.index('-crf') + 1], '30')
        self.assertNotIn('-vf', cmd)


class PathTest(_EnvCase):
    def test_job_dir_rejects_bad_ids(self):
        self.assertIsNone(vt._job_dir('u1', '../../etc'))
        self.assertIsNone(vt._job_dir('u1', 'ABCDEF'))
        self.assertIsNotNone(vt._job_dir('u1', 'a' * 32))

    def test_user_paths_are_hashed(self):
        root = vt._user_root('u1')
        self.assertNotIn('u1', str(root))
        self.assertEqual(root, pathlib.Path(self.tmp, 'video',
                                            vt._user_key('u1')))

    def test_source_path_stays_inside_upload_dir(self):
        upload = _upload()
        path = vt._source_path(upload)
        expected = vt._upload_dir('u1', 7) / 'source.mp4'
        self.assertEqual(path, expected)

    def test_cleanup_removes_stale_temp_dirs(self):
        uploads = vt._user_root('u1') / 'uploads'
        stale = uploads / '.tmp-old'
        fresh = uploads / '.tmp-new'
        stale.mkdir(parents=True)
        fresh.mkdir(parents=True)
        os.utime(str(stale), (1000, 1000))
        vt._cleanup_temp('u1')
        self.assertFalse(stale.exists())
        self.assertTrue(fresh.exists())

    def test_background_path_whitelist(self):
        name = 'b' * 32 + '.png'
        path = vt._background_path('u1', name)
        self.assertEqual(path, vt._backgrounds_dir('u1') / name)
        for bad in ('../x.png', 'x.png', 'ABCDEF' + 'b' * 26 + '.png',
                    'b' * 32 + '.gif', '', None):
            self.assertIsNone(vt._background_path('u1', bad))
        self.assertIsNone(vt._background_path('u1', 'b' * 31 + '.png'))

    def test_cleanup_backgrounds_ttl_and_cap(self):
        folder = vt._backgrounds_dir('u1')
        folder.mkdir(parents=True)
        stale = folder / ('a' * 32 + '.png')
        fresh = folder / ('b' * 32 + '.png')
        stale.write_bytes(b'x')
        fresh.write_bytes(b'y')
        os.utime(str(stale), (1000, 1000))
        vt._cleanup_backgrounds('u1')
        self.assertFalse(stale.exists())
        self.assertTrue(fresh.exists())
        for index in range(vt._MAX_BACKGROUNDS + 3):
            (folder / (('%032x' % index) + '.png')).write_bytes(b'z')
        vt._cleanup_backgrounds('u1')
        self.assertEqual(len(list(folder.iterdir())), vt._MAX_BACKGROUNDS)


class ApiTest(_EnvCase):
    def setUp(self):
        super().setUp()
        self.user = {'name': 'u1'}
        app = FastAPI()
        app.include_router(vt.router)

        @app.middleware('http')
        async def _user(request, call_next):
            request.state.user = self.user['name']
            return await call_next(request)

        self.client = TestClient(app)
        self.ready = patch.object(vt, '_ready_info', return_value={
            'ready': True, 'ffmpegReady': True, 'missing': '',
        })
        self.ready.start()
        self.addCleanup(self.ready.stop)
        self.worker = patch.object(vt, '_ensure_worker', lambda: None)
        self.worker.start()
        self.addCleanup(self.worker.stop)
        self.probe = patch.object(vt, '_probe', return_value={
            'duration': 12.5, 'width': 640, 'height': 360, 'fps': 24.0,
            'video_codec': 'h264', 'audio_codec': 'aac', 'has_audio': True,
            'mime': 'video/mp4',
        })
        self.probe.start()
        self.addCleanup(self.probe.stop)

    def _upload(self, name='clip.mp4', data=None):
        return self.client.post('/video-tools/api/uploads',
                                files={'file': (name, data or _FAKE_MP4_HEAD,
                                                'video/mp4')})

    def test_page_served(self):
        response = self.client.get('/video-tools')
        self.assertEqual(response.status_code, 200)
        self.assertIn('视频小工具', response.text)
        self.assertIn('/static/video-tools.js', response.text)
        self.assertIn('id="waveStudio"', response.text)
        self.assertIn('id="audioInput"', response.text)
        self.assertIn('id="waveBgBtn"', response.text)
        self.assertIn('id="waveRunBtn"', response.text)
        self.assertIn('data-mode="wave"', response.text)

    def test_status_shape(self):
        response = self.client.get('/video-tools/api/status')
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertTrue(data['ok'])
        self.assertTrue(data['ready'])
        self.assertIn('maxMb', data)
        self.assertIn('kinds', data)
        self.assertEqual(data['waveMaxSeconds'], 600)
        self.assertEqual([item['key'] for item in data['waveSizes']],
                         ['16:9', '1:1', '9:16'])
        self.assertTrue(data['waveGradients'])
        self.assertNotIn('waveStyles', data)
        self.assertNotIn('waveColors', data)
        # 只返回布尔值，不暴露 ffmpeg 可执行文件的绝对路径。
        self.assertNotIn('ffmpeg.exe', response.text.lower())
        self.assertNotIn(str(vt._ffmpeg_exe()).lower(), response.text.lower())

    def test_upload_rejects_bad_extension(self):
        response = self._upload('notes.txt')
        self.assertEqual(response.status_code, 400)

    def test_upload_rejects_non_video_content(self):
        response = self._upload('fake.mp4', b'hello this is not a video' * 4)
        self.assertEqual(response.status_code, 400)

    def test_upload_oversize_returns_413(self):
        os.environ['VIDEO_MAX_MB'] = '1'
        data = _FAKE_MP4_HEAD + b'\x00' * (1024 * 1024 + 16)
        response = self._upload('big.mp4', data)
        self.assertEqual(response.status_code, 413)

    def test_upload_success_and_source_file(self):
        os.environ['VIDEO_MAX_UPLOADS'] = '1'
        response = self._upload()
        self.assertEqual(response.status_code, 201)
        upload = response.json()['upload']
        self.assertEqual(upload['name'], 'clip.mp4')
        self.assertEqual(upload['media'], 'video')
        rows = storage.video_upload_list('u1')
        self.assertEqual(len(rows), 1)
        self.assertTrue(vt._source_path(rows[0]).is_file())
        second = self._upload('second.mp4')
        self.assertEqual(second.status_code, 409)
        self.user['name'] = 'u2'
        listing = self.client.get('/video-tools/api/uploads').json()
        self.assertEqual(listing['items'], [])

    def _create_upload(self):
        response = self._upload()
        self.assertEqual(response.status_code, 201)
        return response.json()['upload']['id']

    def _create_audio_upload(self, name='talk.mp3', duration=180.0):
        probe = {
            'duration': duration, 'width': 0, 'height': 0, 'fps': 0,
            'video_codec': '', 'audio_codec': 'mp3', 'has_audio': True,
            'mime': 'audio/mpeg', 'media': 'audio',
        }
        with patch.object(vt, '_probe_audio', return_value=probe):
            response = self.client.post(
                '/video-tools/api/uploads',
                files={'file': (name, b'ID3\x04\x00\x00' + b'\x00' * 64,
                                'audio/mpeg')})
        self.assertEqual(response.status_code, 201)
        return response.json()['upload']['id']

    def _job(self, upload_id, kind='clip', params=None):
        return self.client.post('/video-tools/api/jobs', json={
            'uploadId': upload_id, 'kind': kind,
            'params': params if params is not None else
            {'start': 0, 'end': 2, 'mode': 'fast'},
        })

    def test_job_create_and_validation(self):
        upload_id = self._create_upload()
        response = self._job(upload_id)
        self.assertEqual(response.status_code, 202)
        job = response.json()['job']
        self.assertEqual(job['status'], 'queued')
        self.assertEqual(job['kindLabel'], '截取片段')
        self.assertEqual(job['params']['end'], 2.0)

        bad = self._job(upload_id, params={'start': 3, 'end': 2})
        self.assertEqual(bad.status_code, 400)
        unknown = self._job(upload_id, kind='merge')
        self.assertEqual(unknown.status_code, 400)
        missing = self._job(999999)
        self.assertEqual(missing.status_code, 404)

    def test_audio_upload_and_gradient_wave_job(self):
        upload_id = self._create_audio_upload()
        listing = self.client.get('/video-tools/api/uploads').json()
        item = listing['items'][0]
        self.assertEqual(item['media'], 'audio')
        self.assertEqual(item['audioCodec'], 'mp3')

        response = self._job(upload_id, kind='wave', params={
            'ratio': '9:16', 'theme': 'gradient', 'gradient': 'forest',
        })
        self.assertEqual(response.status_code, 202)
        job = response.json()['job']
        self.assertEqual(job['kind'], 'wave')
        self.assertEqual(job['kindLabel'], '音频配图')
        self.assertEqual(job['params']['ratio'], '9:16')

        filtered = self.client.get('/video-tools/api/jobs?kind=wave').json()
        self.assertEqual([row['id'] for row in filtered['items']], [job['id']])
        other = self.client.get('/video-tools/api/jobs?kind=clip').json()
        self.assertEqual(other['items'], [])

        video_id = self._create_upload()
        bad = self._job(video_id, kind='wave', params={'theme': 'gradient'})
        self.assertEqual(bad.status_code, 400)

    def test_wave_ai_background_must_exist(self):
        upload_id = self._create_audio_upload()
        name = 'a' * 32 + '.png'
        missing = self._job(upload_id, kind='wave', params={
            'theme': 'ai', 'background': name,
        })
        self.assertEqual(missing.status_code, 400)

        folder = vt._backgrounds_dir('u1')
        folder.mkdir(parents=True, exist_ok=True)
        (folder / name).write_bytes(b'\xff\xd8\xff\xe0' + b'\x00' * 32)
        ok = self._job(upload_id, kind='wave', params={
            'theme': 'ai', 'background': name,
        })
        self.assertEqual(ok.status_code, 202)
        self.assertEqual(ok.json()['job']['params']['theme'], 'ai')

    def test_background_upload_and_validation(self):
        png = b'\x89PNG\r\n\x1a\n' + b'\x00' * 64
        probe = {
            'duration': 0, 'width': 1920, 'height': 1080, 'fps': 0,
            'video_codec': 'png', 'audio_codec': '', 'has_audio': False,
            'mime': 'image/png', 'media': 'image',
        }
        with patch.object(vt, '_probe_image', return_value=probe):
            response = self.client.post(
                '/video-tools/api/backgrounds',
                files={'file': ('bg.png', png, 'image/png')})
        self.assertEqual(response.status_code, 201)
        background = response.json()['background']
        self.assertRegex(background['name'], r'^[0-9a-f]{32}\.png$')
        self.assertEqual(background['width'], 1920)
        self.assertTrue((vt._backgrounds_dir('u1') /
                         background['name']).is_file())

        bad_ext = self.client.post(
            '/video-tools/api/backgrounds',
            files={'file': ('bg.gif', b'GIF89a' + b'\x00' * 40,
                            'image/gif')})
        self.assertEqual(bad_ext.status_code, 400)
        with patch.object(vt, '_probe_image', return_value=probe):
            bad_body = self.client.post(
                '/video-tools/api/backgrounds',
                files={'file': ('bg.png', b'not really png' * 4,
                                'image/png')})
        self.assertEqual(bad_body.status_code, 400)

    def test_active_and_daily_limits(self):
        upload_id = self._create_upload()
        os.environ['VIDEO_MAX_ACTIVE'] = '1'
        self.assertEqual(self._job(upload_id, kind='gif',
                                   params={'start': 0, 'duration': 2}).status_code,
                         202)
        blocked = self._job(upload_id, kind='contact', params={'grid': '3x3'})
        self.assertEqual(blocked.status_code, 409)

        os.environ['VIDEO_MAX_ACTIVE'] = '5'
        os.environ['VIDEO_DAILY_JOBS'] = '1'
        quota = self._job(upload_id, kind='contact', params={'grid': '3x3'})
        self.assertEqual(quota.status_code, 429)

    def test_job_ownership_and_delete_flow(self):
        upload_id = self._create_upload()
        job_id = self._job(upload_id).json()['job']['id']
        self.assertEqual(self.client.get(
            '/video-tools/api/jobs/' + job_id).status_code, 200)
        self.assertEqual(self.client.delete(
            '/video-tools/api/jobs/' + job_id).status_code, 409)

        self.user['name'] = 'u2'
        self.assertEqual(self.client.get(
            '/video-tools/api/jobs/' + job_id).status_code, 404)
        self.assertEqual(self.client.delete(
            '/video-tools/api/jobs/' + job_id).status_code, 404)
        self.user['name'] = 'u1'

        storage.video_job_update(job_id, {'status': 'succeeded'})
        self.assertEqual(self.client.delete(
            '/video-tools/api/jobs/' + job_id).status_code, 200)

    def test_upload_delete_busy_and_ok(self):
        upload_id = self._create_upload()
        self._job(upload_id)
        blocked = self.client.delete(
            '/video-tools/api/uploads/%d' % upload_id)
        self.assertEqual(blocked.status_code, 409)
        self.user['name'] = 'u2'
        self.assertEqual(self.client.delete(
            '/video-tools/api/uploads/%d' % upload_id).status_code, 404)
        self.user['name'] = 'u1'
        job = storage.video_job_list('u1')[0]
        storage.video_job_update(job['id'], {'status': 'failed'})
        ok = self.client.delete('/video-tools/api/uploads/%d' % upload_id)
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(storage.video_upload_count('u1'), 0)

    def test_file_download_whitelist(self):
        upload_id = self._create_upload()
        job_id = self._job(upload_id).json()['job']['id']
        folder = vt._job_dir('u1', job_id)
        folder.mkdir(parents=True)
        (folder / 'clip.mp4').write_bytes(b'VIDEODATA')
        storage.video_job_update(job_id, {
            'status': 'succeeded',
            'outputs': [{'index': 1, 'name': 'clip.mp4', 'label': '截取片段',
                         'size': 9, 'mime': 'video/mp4'}],
        })
        ok = self.client.get('/video-tools/api/jobs/%s/files/1' % job_id)
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(ok.content, b'VIDEODATA')
        self.assertIn("filename*=UTF-8''clip.mp4",
                      ok.headers.get('content-disposition', ''))
        self.assertEqual(self.client.get(
            '/video-tools/api/jobs/%s/files/2' % job_id).status_code, 404)
        self.assertEqual(self.client.get(
            '/video-tools/api/jobs/%s/files/1' % ('a' * 32)).status_code, 404)
        self.user['name'] = 'u2'
        self.assertEqual(self.client.get(
            '/video-tools/api/jobs/%s/files/1' % job_id).status_code, 404)


def _ffmpeg_ready():
    if not vt._ffmpeg_exe():
        return False
    return {'libx264', 'aac', 'libmp3lame'}.issubset(vt._encoders())


@unittest.skipUnless(_ffmpeg_ready(), '需要带 libx264/aac/libmp3lame 的 ffmpeg')
class IntegrationTest(_EnvCase):
    def test_all_operations_produce_files(self):
        src = pathlib.Path(self.tmp, 'src.mp4')
        subprocess.run([vt._ffmpeg_exe(), '-y', '-hide_banner', '-loglevel',
                        'error', '-f', 'lavfi', '-i',
                        'testsrc=size=160x120:rate=15:duration=2',
                        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
                        '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
                        '-c:a', 'aac', '-shortest', str(src)], check=True,
                       timeout=120)
        probed = vt._probe(src)
        self.assertGreaterEqual(probed['duration'], 1.5)
        self.assertEqual((probed['width'], probed['height']), (160, 120))
        self.assertTrue(probed['has_audio'])

        upload = _upload(duration=probed['duration'], width=160, height=120,
                         fps=15, audio_codec='aac', has_audio=1)

        out = pathlib.Path(self.tmp, 'out')
        out.mkdir()

        def run(name, func, params, up=None):
            folder = out / name
            folder.mkdir()
            outputs, _ = func(src, folder, params, up or upload)
            for item in outputs:
                path = folder / item['name']
                self.assertTrue(path.is_file(), name + ' 缺少 ' + item['name'])
                self.assertGreater(path.stat().st_size, 0)

        run('clip-fast', vt._run_clip, {'start': 0.2, 'end': 1.2, 'mode': 'fast'})
        run('clip-precise', vt._run_clip,
            {'start': 0.2, 'end': 1.2, 'mode': 'precise'})
        run('gif', vt._run_gif,
            {'start': 0, 'duration': 1, 'width': 480, 'fps': 12})
        run('audio-m4a', vt._run_audio, {'format': 'm4a'})
        run('audio-mp3', vt._run_audio, {'format': 'mp3'})
        run('audio-wav', vt._run_audio, {'format': 'wav'})
        run('frames', vt._run_frames, {'times': [0.2, 1.2]})
        run('contact', vt._run_contact, {'grid': '3x3'})
        run('compress', vt._run_compress, {'quality': 'balanced', 'cap': 720})

        audio_probe = vt._probe_audio(src)
        self.assertEqual(audio_probe['media'], 'audio')
        self.assertGreater(audio_probe['duration'], 1.5)
        audio_upload = _audio_upload(duration=audio_probe['duration'],
                                     mime='audio/mp4', audio_codec='aac')
        background = pathlib.Path(self.tmp, 'background.png')
        subprocess.run([vt._ffmpeg_exe(), '-y', '-hide_banner', '-loglevel',
                        'error', '-f', 'lavfi', '-i',
                        'color=c=0x224466:s=320x180', '-frames:v', '1',
                        str(background)], check=True, timeout=60)
        run('wave-gradient', vt._run_wave, {
            'ratio': '16:9', 'theme': 'gradient',
            'gradient': 'night', 'background': '',
        }, audio_upload)
        run('wave-ai', vt._run_wave, {
            'ratio': '1:1', 'theme': 'ai', 'gradient': 'night',
            'background': 'x', 'backgroundPath': str(background),
        }, audio_upload)


if __name__ == '__main__':
    unittest.main()
