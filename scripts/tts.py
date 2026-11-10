#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""dsh-voice 合成后端。

从 stdin 读一份 JSON 任务，把每行文本合成一个音频文件，把结果写回 stdout（JSON）。

任务格式：
{
  "engine": "edge" | "http",
  "texts": ["第一句", "第二句", ...],
  "voice": "zh-CN-XiaoxiaoNeural",
  "rate": 0,          # 相对百分比，+8 表示 +8%
  "pitch": 0,         # 相对 Hz，+4 表示 +4Hz
  "volume": 0,        # 相对百分比
  "outDir": "E:/.../audio",
  "prefix": "line",
  "ffprobe": "D:/.../ffprobe.exe",
  "endpoint": "http://127.0.0.1:8848/tts",
  "styleHint": "语气俏皮"
}

结果：
{
  "ok": true,
  "engine": "edge",
  "voice": "...",
  "files": [{"index": 1, "path": "...", "seconds": 3.21, "estimated": false, "words": [{"text": "...", "offset": 0.0, "duration": 0.3}]}],
  "total": 32.1
}

只用标准库 + edge_tts；HTTP 引擎也走 urllib，不额外依赖。
"""

import asyncio
import base64
import json
import os
import subprocess
import sys
import time
import urllib.request

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

MAX_TEXT = 2000
MAX_LINES = 200


def clamp(value, low, high):
    try:
        number = float(value)
    except (TypeError, ValueError):
        number = 0.0
    return max(low, min(high, number))


def fmt_percent(value):
    number = int(round(clamp(value, -50, 100)))
    return f"{number:+d}%"


def fmt_hz(value):
    number = int(round(clamp(value, -50, 50)))
    return f"{number:+d}Hz"


def probe_duration(path, ffprobe):
    """优先 ffprobe；没有就按 48kbps CBR 估算，并标记 estimated。"""
    if ffprobe and os.path.isfile(ffprobe):
        try:
            out = subprocess.run(
                [ffprobe, "-v", "error", "-show_entries", "format=duration",
                 "-of", "default=noprint_wrappers=1:nokey=1", path],
                capture_output=True, text=True, timeout=20,
            )
            if out.returncode == 0 and out.stdout.strip():
                return round(float(out.stdout.strip()), 3), False
        except Exception:
            pass
    try:
        size = os.path.getsize(path)
        return round(size * 8.0 / 48000.0, 3), True
    except OSError:
        return 0.0, True


async def synth_edge(text, path, voice, rate, pitch, volume, words_out):
    import edge_tts

    communicate = edge_tts.Communicate(
        text, voice, rate=fmt_percent(rate), pitch=fmt_hz(pitch), volume=fmt_percent(volume),
    )
    with open(path, "wb") as handle:
        async for chunk in communicate.stream():
            if chunk["type"] == "audio":
                handle.write(chunk["data"])
            elif chunk["type"] == "WordBoundary":
                # offset / duration 单位是 100 纳秒
                words_out.append({
                    "text": chunk.get("text", ""),
                    "offset": round(chunk.get("offset", 0) / 1e7, 3),
                    "duration": round(chunk.get("duration", 0) / 1e7, 3),
                })


def synth_http(job, text, base_path):
    """调用自建 TTS（含 CosyVoice 桥）。返回 (实际文件路径, 格式提示)。"""
    endpoint = job.get("endpoint") or ""
    if not endpoint:
        raise RuntimeError("engine=http/cosyvoice 但没有配置服务地址")
    cosy = job.get("cosyvoice") or {}
    body = {
        "text": text,
        "voice": job.get("voice") or "",
        "rate": job.get("rate", 0),
        "pitch": job.get("pitch", 0),
        "volume": job.get("volume", 0),
        "styleHint": job.get("styleHint") or "",
        "format": "mp3",
    }
    # CosyVoice 桥的参数：mode / speaker / prompt_wav / prompt_text / instruct / speed
    for key in ("mode", "speaker", "prompt_wav", "prompt_text", "instruct", "speed"):
        if key in cosy:
            body[key] = cosy[key]
    request = urllib.request.Request(
        endpoint, data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json; charset=utf-8", "Accept": "audio/*, application/json"},
        method="POST",
    )
    started = time.time()
    with urllib.request.urlopen(request, timeout=300) as response:
        content_type = (response.headers.get("Content-Type") or "").lower()
        payload = response.read()
    if "json" in content_type:
        data = json.loads(payload.decode("utf-8") or "{}")
        if isinstance(data, dict) and data.get("ok") is False:
            raise RuntimeError(str(data.get("error") or "TTS 服务返回失败"))
        if isinstance(data, dict) and data.get("path"):
            source = data["path"]
            if os.path.isfile(source):
                return source, "file"
            raise RuntimeError(f"TTS 服务返回的 path 不存在: {source}")
        encoded = data.get("audio_base64") or data.get("audio") if isinstance(data, dict) else None
        if not encoded:
            raise RuntimeError("TTS 服务返回的 JSON 里没有 audio_base64 / path")
        target = base_path + ".mp3"
        with open(target, "wb") as handle:
            handle.write(base64.b64decode(encoded))
        return target, "mp3"
    if not payload:
        raise RuntimeError(f"TTS 服务在 {time.time() - started:.1f}s 后返回了空音频")
    if "wav" in content_type:
        target, kind = base_path + ".wav", "wav"
    elif "mpeg" in content_type or "mp3" in content_type:
        target, kind = base_path + ".mp3", "mp3"
    elif "ogg" in content_type:
        target, kind = base_path + ".ogg", "ogg"
    else:
        target, kind = base_path + ".audio", "other"
    with open(target, "wb") as handle:
        handle.write(payload)
    return target, kind


def transcode_audio(ffmpeg, ffprobe, source, base_path):
    """把任意音频统一成视频管线能吃的格式。

    优先 libmp3lame（完整版 ffmpeg 自带），退而求其次用 mp3_mf / aac。
    每次转完都拿 ffprobe 比对源时长——精简版 ffmpeg 的 mp3_mf 会把 1 秒压成
    0.57 秒，这种"成功但截断"的输出必须挡掉，否则旁白和画面会错位。
    """
    source_seconds, _ = probe_duration(source, ffprobe)
    candidates = (("libmp3lame", ".mp3"), ("mp3_mf", ".mp3"), ("aac", ".m4a"))
    last_error = ""
    for codec, extension in candidates:
        target = base_path + extension
        result = subprocess.run(
            [ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-i", source,
             "-codec:a", codec, "-b:a", "192k", "-ar", "44100", target],
            capture_output=True, text=True, timeout=300,
        )
        if result.returncode != 0 or not os.path.isfile(target) or os.path.getsize(target) == 0:
            last_error = f"{codec}: {(result.stderr or '').strip()[:160] or '输出为空'}"
            continue
        if source_seconds > 0 and ffprobe:
            out_seconds, _ = probe_duration(target, ffprobe)
            if out_seconds > 0 and abs(out_seconds - source_seconds) / source_seconds > 0.1:
                last_error = f"{codec}: 时长异常（{out_seconds:.2f}s vs 源 {source_seconds:.2f}s）"
                try:
                    os.remove(target)
                except OSError:
                    pass
                continue
        return target
    raise RuntimeError("音频转码失败：" + (last_error or "没有可用的编码器"))


async def run(job):
    texts = job.get("texts") or []
    if not isinstance(texts, list) or not texts:
        raise RuntimeError("texts 必须是非空数组")
    if len(texts) > MAX_LINES:
        raise RuntimeError(f"一次最多 {MAX_LINES} 行，收到 {len(texts)} 行")

    out_dir = job.get("outDir") or os.path.join(os.getcwd(), "voice-out")
    os.makedirs(out_dir, exist_ok=True)
    prefix = (job.get("prefix") or "line").strip() or "line"
    engine = (job.get("engine") or "edge").lower()
    ffprobe = job.get("ffprobe") or ""
    voice = job.get("voice") or "zh-CN-XiaoxiaoNeural"
    rate = job.get("rate", 0)
    pitch = job.get("pitch", 0)
    volume = job.get("volume", 0)

    files = []
    ffmpeg = job.get("ffmpeg") or ""
    for index, raw in enumerate(texts, start=1):
        text = str(raw or "").strip()
        if not text:
            continue
        if len(text) > MAX_TEXT:
            raise RuntimeError(f"第 {index} 行有 {len(text)} 字，超过单行上限 {MAX_TEXT}")
        base = os.path.join(out_dir, f"{prefix}{index:02d}")
        words = []
        if engine == "edge":
            target = base + ".mp3"
            await synth_edge(text, target, voice, rate, pitch, volume, words)
        elif engine in ("http", "cosyvoice"):
            target, kind = synth_http(job, text, base)
            if kind != "mp3" and ffmpeg:
                source = target
                try:
                    target = transcode_audio(ffmpeg, ffprobe, source, base)
                    # 转码成功就删掉原始 wav，否则每行留两份，长片能白占一倍磁盘
                    if os.path.abspath(target) != os.path.abspath(source) and os.path.isfile(source):
                        os.remove(source)
                except Exception as error:  # 转码失败保留原始 wav，别因此整片失败
                    print(f"  ! 第 {index} 行转码失败，保留 {os.path.basename(source)}: {error}",
                          file=sys.stderr, flush=True)
        else:
            raise RuntimeError(f"未知引擎: {engine}")
        if not os.path.isfile(target) or os.path.getsize(target) == 0:
            raise RuntimeError(f"第 {index} 行没有生成有效音频（检查服务、音色名或参考音频）")
        seconds, estimated = probe_duration(target, ffprobe)
        files.append({
            "index": index,
            "line": index,
            "text": text,
            "path": target.replace("\\", "/"),
            "seconds": seconds,
            "estimated": estimated,
            "words": words,
        })
        print(f"{prefix}{index:02d}  {seconds:6.2f}s  {text[:30]}", file=sys.stderr, flush=True)

    total = round(sum(item["seconds"] for item in files), 3)
    return {
        "ok": True,
        "engine": engine,
        "voice": voice,
        "rate": rate,
        "pitch": pitch,
        "volume": volume,
        "files": files,
        "total": total,
        "outDir": out_dir.replace("\\", "/"),
    }


def main():
    try:
        # 直接读字节再按 UTF-8 解：Windows 下 sys.stdin 的编码取决于控制台代码页，
        # 中文任务用 sys.stdin.read() 可能抛 UnicodeEncodeError / 收到代理字符。
        raw = sys.stdin.buffer.read().decode("utf-8", errors="replace")
        job = json.loads(raw or "{}")
        result = asyncio.run(run(job))
    except Exception as error:  # noqa: BLE001 — 统一回传给 node 侧
        result = {"ok": False, "error": f"{type(error).__name__}: {error}"}
    payload = json.dumps(result, ensure_ascii=False)
    try:
        sys.stdout.buffer.write(payload.encode("utf-8"))
        sys.stdout.buffer.flush()
    except Exception:
        sys.stdout.write(payload)
        sys.stdout.flush()
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())