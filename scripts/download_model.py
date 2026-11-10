"""从 ModelScope 下载 CosyVoice 模型。

单独成文件而不是塞在 ps1 的 here-string 里：PowerShell 5.1 读无 BOM 的 UTF-8 脚本
会按 GBK 解码，内嵌的多行 Python 一旦带中文就容易解析炸掉。

推理只需要 llm.pt / flow.pt / hift.pt / campplus.onnx / speech_tokenizer_v3.onnx
以及各 yaml、tokenizer 小文件；下面这些默认跳过，能省约 4GB：
  llm.rl.pt                            RL 训练权重，推理不用
  *.fp32.onnx                          TensorRT 导出件
  *batch.onnx                          批量推理用的 onnx
  vllm/*                               vllm 加速目录
"""
import argparse
import os

SKIP_PATTERNS = ["llm.rl.pt", "*.fp32.onnx", "*batch.onnx", "vllm/*"]


def main():
    parser = argparse.ArgumentParser(description="Download a CosyVoice model from ModelScope")
    parser.add_argument("--model-id", required=True, help="如 FunAudioLLM/Fun-CosyVoice3-0.5B-2512")
    parser.add_argument("--local-dir", required=True)
    parser.add_argument("--keep-all", action="store_true", help="不跳过任何文件")
    args = parser.parse_args()

    from modelscope import snapshot_download

    target = os.path.abspath(args.local_dir)
    os.makedirs(target, exist_ok=True)
    kwargs = {"local_dir": target}

    if args.keep_all:
        snapshot_download(args.model_id, **kwargs)
    else:
        print("  skipping " + ", ".join(SKIP_PATTERNS), flush=True)
        try:
            snapshot_download(args.model_id, ignore_file_pattern=SKIP_PATTERNS, **kwargs)
        except TypeError:
            print("  (this modelscope build has no ignore_file_pattern, downloading everything)", flush=True)
            snapshot_download(args.model_id, **kwargs)

    print("model ready: " + target, flush=True)


if __name__ == "__main__":
    main()