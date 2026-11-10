#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""CosyVoice 服务桥（dsh-voice 的可选引擎后端）。

在**已经装好 CosyVoice 的 Python 环境**里运行：

    python cosyvoice_bridge.py --model-dir D:/models/CosyVoice2-0.5B --port 8849

它只做四件事：加载一次模型、暴露 HTTP、按模式推理、把 WAV 吐回去。
不依赖 FastAPI / uvicorn，纯标准库 http.server —— 少装一个依赖，就少一个装不上的理由。

接口：
  GET  /health   -> {"ok":true,"model":"...","sample_rate":24000,"speakers":[...],"ready":true}
  GET  /voices   -> {"sft":["中文女", ...]}
  POST /tts      -> audio/wav 字节
       body: {"text":"...", "mode":"sft|zero_shot|instruct|cross_lingual",
              "speaker":"中文女", "prompt_wav":"D:/.../ref.wav", "prompt_text":"参考音频逐字文本",
              "instruct":"用四川话说这句话", "speed":1.0}

支持 CosyVoice2 与 Fun-CosyVoice3：按模型目录里的文件自动挑选加载类。
"""

import argparse
import io
import json
import os
import sys
import threading
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

MAX_BODY = 64 * 1024
MAX_TEXT = 2000

MODEL = None
MODEL_NAME = ""
SAMPLE_RATE = 24000
SPEAKERS = []
LOCK = threading.Lock()


def log(message):
    print(f"[cosyvoice-bridge] {message}", file=sys.stderr, flush=True)


def prepare_paths(repo):
    """把仓库根和 third_party/Matcha-TTS 塞进 sys.path。

    CosyVoice 的 example.py 只 append 了 Matcha-TTS，靠的是"在仓库目录下运行"；
    我们用绝对路径启动，所以两个都得显式加，否则 import cosyvoice 或
    matcha 会直接 ModuleNotFoundError。
    """
    if not repo:
        return
    repo = os.path.abspath(repo)
    for candidate in (repo, os.path.join(repo, "third_party", "Matcha-TTS")):
        if os.path.isdir(candidate) and candidate not in sys.path:
            sys.path.insert(0, candidate)
    log(f"sys.path += {repo}")


def patch_audio_loader():
    """修 torchaudio 新版读 wav 的问题。

    torchaudio 2.9+ 把 backend='soundfile' 的实现移交给 torchcodec，
    没装 torchcodec 时 load_wav 直接 ModuleNotFoundError；而 torchcodec 又对
    torch 版本和系统 FFmpeg 很挑。CosyVoice 只需要"wav → tensor"，
    用已经装好的 soundfile 自己实现最省事，也不动仓库代码。
    """
    try:
        import soundfile as sf
        import torch
        import torchaudio
        import cosyvoice.cli.frontend as frontend_mod
        from cosyvoice.utils import file_utils

        def load_wav(wav, target_sr):
            data, sr = sf.read(wav, dtype="float32", always_2d=True)
            speech = torch.from_numpy(data.T.copy())
            if sr != target_sr and sr > 0:
                speech = torchaudio.functional.resample(speech, sr, target_sr)
            return speech

        frontend_mod.load_wav = load_wav
        file_utils.load_wav = load_wav
        log("patched soundfile wav loader")
    except Exception as error:  # 装了 torchcodec 的话不补也能跑
        log(f"wav loader patch skipped: {error}")


def detect_model_name(model_dir):
    if os.path.exists(os.path.join(model_dir, "cosyvoice3.yaml")):
        return "CosyVoice3"
    if os.path.exists(os.path.join(model_dir, "cosyvoice2.yaml")):
        return "CosyVoice2"
    if os.path.exists(os.path.join(model_dir, "cosyvoice.yaml")):
        return "CosyVoice"
    return "CosyVoice"


def load_model(model_dir, fp16=False, load_trt=False):
    """优先用官方 AutoModel：它按目录里的 yaml 自己挑 CosyVoice / 2 / 3，
    省得我们跟着版本猜类名。老仓库没有 AutoModel 时回退到按 yaml 手动选。"""
    global MODEL, MODEL_NAME, SAMPLE_RATE, SPEAKERS

    name = detect_model_name(model_dir)
    log(f"loading {name} from {model_dir} (fp16={fp16})")
    try:
        from cosyvoice.cli.cosyvoice import AutoModel

        # AutoModel 会把 kwargs 透传给具体类；CosyVoice3 的构造函数不吃 load_jit。
        MODEL = AutoModel(model_dir=model_dir, fp16=fp16, load_trt=load_trt)
    except (ImportError, TypeError) as error:
        log(f"AutoModel 不可用（{error}），回退到手动选类")
        from cosyvoice.cli import cosyvoice as module

        classes = {
            "CosyVoice3": getattr(module, "CosyVoice3", None) or getattr(module, "CosyVoice2"),
            "CosyVoice2": getattr(module, "CosyVoice2"),
            "CosyVoice": getattr(module, "CosyVoice"),
        }
        cls = classes.get(name) or getattr(module, "CosyVoice2")
        if cls is None:
            raise RuntimeError("cosyvoice.cli.cosyvoice 里找不到可用的模型类")
        MODEL = cls(model_dir, fp16=fp16)

    MODEL_NAME = name
    SAMPLE_RATE = int(getattr(MODEL, "sample_rate", 24000))
    try:
        SPEAKERS = list(MODEL.list_available_spks())
    except Exception:
        SPEAKERS = []
    log(f"ready: {name}, sample_rate={SAMPLE_RATE}, speakers={SPEAKERS}")


COSY3_SYSTEM = "You are a helpful assistant."
COSY3_MARK = "<|endofprompt|>"


def cosy3_wrap(text):
    """CosyVoice3 的 prompt / instruct 需要 system 前缀。

    官方 example 里每个调用都手写了 'You are a helpful assistant.<|endofprompt|>'，
    漏掉会让克隆音色明显跑偏。用户已经自己带了标记就不重复加。
    """
    text = (text or "").strip()
    if COSY3_MARK in text:
        return text
    return f"{COSY3_SYSTEM}{COSY3_MARK}{text}"


def cosy3_instruct(text):
    """instruct 的形状是 'You are a helpful assistant. 请用广东话表达。<|endofprompt|>'。"""
    text = (text or "").strip()
    if COSY3_MARK in text:
        return text
    return f"{COSY3_SYSTEM} {text}{COSY3_MARK}"


def synth(payload):
    from cosyvoice.utils.file_utils import load_wav
    import soundfile as sf
    import torch

    text = str(payload.get("text") or "").strip()
    if not text:
        raise ValueError("text 不能为空")
    if len(text) > MAX_TEXT:
        raise ValueError(f"单句最多 {MAX_TEXT} 字，收到 {len(text)}")

    mode = str(payload.get("mode") or "zero_shot").strip().lower()
    speed = float(payload.get("speed") or 1.0)
    speed = max(0.5, min(2.0, speed))
    prompt_wav = str(payload.get("prompt_wav") or "").strip()
    prompt_text = str(payload.get("prompt_text") or "").strip()
    instruct = str(payload.get("instruct") or "").strip()
    speaker = str(payload.get("speaker") or "").strip()
    is_cosy3 = MODEL_NAME == "CosyVoice3"

    if mode in ("clone", "zero_shot", "zero-shot"):
        if not prompt_wav or not os.path.isfile(prompt_wav):
            raise ValueError(f"zero_shot 需要有效的 prompt_wav，收到: {prompt_wav!r}")
        if not prompt_text:
            raise ValueError("zero_shot 需要 prompt_text（参考音频里逐字说的话）")
        if is_cosy3:
            prompt_text = cosy3_wrap(prompt_text)
        generator = MODEL.inference_zero_shot(text, prompt_text, prompt_wav, stream=False, speed=speed)
    elif mode == "instruct":
        if not prompt_wav or not os.path.isfile(prompt_wav):
            raise ValueError(f"instruct 需要有效的 prompt_wav，收到: {prompt_wav!r}")
        if not instruct:
            raise ValueError("instruct 模式需要 instruct 文本，例如「用四川话说这句话」")
        if is_cosy3:
            instruct = cosy3_instruct(instruct)
        generator = MODEL.inference_instruct2(text, instruct, prompt_wav, stream=False, speed=speed)
    elif mode == "cross_lingual":
        if not prompt_wav or not os.path.isfile(prompt_wav):
            raise ValueError(f"cross_lingual 需要有效的 prompt_wav，收到: {prompt_wav!r}")
        if is_cosy3:
            text = cosy3_wrap(text)
        generator = MODEL.inference_cross_lingual(text, prompt_wav, stream=False, speed=speed)
    elif mode == "sft":
        if not speaker:
            speaker = SPEAKERS[0] if SPEAKERS else "中文女"
        generator = MODEL.inference_sft(text, speaker, stream=False, speed=speed)
    else:
        raise ValueError(f"未知 mode: {mode}（可选 sft / zero_shot / instruct / cross_lingual）")

    chunks = []
    for item in generator:
        speech = item.get("tts_speech") if isinstance(item, dict) else item
        if speech is None:
            continue
        chunks.append(speech.detach().cpu())
    if not chunks:
        raise RuntimeError("模型没有返回音频")
    audio = torch.cat(chunks, dim=1) if len(chunks) > 1 else chunks[0]

    # 不用 torchaudio.save：新版它会转交 torchcodec，而 torchcodec 依赖系统
    # FFmpeg 的 DLL（Windows 上多半没有 full-shared 版），这一步最容易整段失败。
    # soundfile 自带 libsndfile，写 wav 反而最稳。
    buffer = io.BytesIO()
    samples = audio.squeeze(0).to(torch.float32).numpy()
    sf.write(buffer, samples, SAMPLE_RATE, format="WAV", subtype="PCM_16")
    buffer.seek(0)
    return buffer.read()


class Handler(BaseHTTPRequestHandler):
    server_version = "dsh-voice-cosyvoice/1.0"

    def log_message(self, fmt, *args):  # 静音默认访问日志
        pass

    def _send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/health":
            self._send_json(200, {
                "ok": True,
                "ready": MODEL is not None,
                "model": MODEL_NAME,
                "sample_rate": SAMPLE_RATE,
                "speakers": SPEAKERS,
            })
            return
        if path == "/voices":
            self._send_json(200, {"sft": SPEAKERS})
            return
        self._send_json(404, {"ok": False, "error": "not found"})

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        if path != "/tts":
            self._send_json(404, {"ok": False, "error": "not found"})
            return
        if MODEL is None:
            self._send_json(503, {"ok": False, "error": "模型尚未加载完成"})
            return
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BODY * 1024:
            self._send_json(413, {"ok": False, "error": "请求体为空或过大"})
            return
        try:
            payload = json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception as error:
            self._send_json(400, {"ok": False, "error": f"JSON 解析失败: {error}"})
            return
        try:
            with LOCK:
                audio = synth(payload)
        except Exception as error:
            log("synth failed:\n" + traceback.format_exc())
            self._send_json(500, {"ok": False, "error": str(error)})
            return
        self.send_response(200)
        self.send_header("Content-Type", "audio/wav")
        self.send_header("Content-Length", str(len(audio)))
        self.end_headers()
        self.wfile.write(audio)


def detach_console():
    """Windows 服务模式下脱离父控制台。

    插件用 detached + 文件 stdio 启动 bridge，但进程仍挂在父控制台上，
    DSH 重启/窗口关闭时 CTRL_CLOSE 会把它一起带走——日志里那行
    `forrtl: error (200): program aborting due to window-CLOSE event` 就是它。
    FreeConsole 之后这条信号送不到，服务才能真正常驻。
    手动调试想保留 Ctrl+C 时加 --keep-console。
    """
    if sys.platform != "win32":
        return
    try:
        import ctypes
        if ctypes.windll.kernel32.FreeConsole():
            log("detached from parent console")
    except Exception as error:
        log(f"FreeConsole skipped: {error}")


def main():
    parser = argparse.ArgumentParser(description="CosyVoice HTTP bridge for dsh-voice")
    parser.add_argument("--model-dir", required=True, help="CosyVoice / 2 / 3 模型目录")
    parser.add_argument("--repo", default=os.environ.get("COSYVOICE_REPO", ""), help="CosyVoice 仓库路径（含 cosyvoice/ 与 third_party/Matcha-TTS）")
    parser.add_argument("--port", type=int, default=8849)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--fp16", action="store_true", help="半精度（显存小于 8G 建议开）")
    parser.add_argument("--load-trt", action="store_true", help="TensorRT 加速（需要预编译 engine）")
    parser.add_argument("--load-jit", action="store_true", help="已废弃，保留只为兼容旧命令")
    parser.add_argument("--keep-console", action="store_true", help="不脱离控制台（方便 Ctrl+C 调试）")
    args = parser.parse_args()

    if not args.keep_console:
        detach_console()
    prepare_paths(args.repo)
    patch_audio_loader()
    load_model(args.model_dir, fp16=args.fp16, load_trt=args.load_trt)

    server = ThreadingHTTPServer((args.host, args.port), Handler)
    log(f"listening on http://{args.host}:{args.port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        log("shutting down")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()