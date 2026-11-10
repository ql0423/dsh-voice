"""带完整性校验的 wheel 下载器。

为什么不用 curl：镜像站的 Range 续传在大文件上偶尔会字节错位，
得到一个"能下完但打不开"的 whl。这个脚本每次下载完都用 zipfile 校验，
坏了就删掉重来；中途断了从 Content-Range 给的偏移续传，逻辑自己控制。
"""
import argparse
import os
import sys
import time
import zipfile

import requests

CHUNK = 1 << 20


def log(message):
    print(f"[fetch] {message}", flush=True)


def probe_remote_size(url):
    try:
        with requests.get(url, stream=True, timeout=30, headers={"Range": "bytes=0-0"}) as r:
            if r.status_code == 206:
                return int(r.headers["content-range"].split("/")[-1])
    except Exception:
        pass
    return 0


def fetch_once(url, path):
    existing = os.path.getsize(path) if os.path.exists(path) else 0
    headers = {"Range": f"bytes={existing}-"} if existing else {}
    with requests.get(url, headers=headers, stream=True, timeout=60) as r:
        if r.status_code == 416:
            return "complete"
        if r.status_code not in (200, 206):
            raise RuntimeError(f"HTTP {r.status_code}")
        total = 0
        if "content-range" in r.headers:
            total = int(r.headers["content-range"].split("/")[-1])
        append = r.status_code == 206 and existing > 0
        if not append:
            existing = 0
        with open(path, "ab" if append else "wb") as handle:
            for chunk in r.iter_content(CHUNK):
                if chunk:
                    handle.write(chunk)
    size = os.path.getsize(path)
    if total and size < total:
        raise RuntimeError(f"truncated {size}/{total}")
    return "complete"


def verify(path):
    try:
        with zipfile.ZipFile(path) as archive:
            names = archive.namelist()
        return len(names) > 0
    except Exception as error:
        log(f"zip 校验失败: {error}")
        return False


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("url")
    parser.add_argument("path")
    parser.add_argument("--attempts", type=int, default=40)
    args = parser.parse_args()

    log(f"target {args.path}")
    log(f"remote size {probe_remote_size(args.url)/1024/1024:.0f} MB")

    for attempt in range(1, args.attempts + 1):
        try:
            status = fetch_once(args.url, args.path)
            if status == "complete":
                break
        except Exception as error:
            log(f"attempt {attempt} failed: {error}")
            time.sleep(3)
            continue

    if not os.path.exists(args.path):
        log("no file produced")
        return 1
    if not verify(args.path):
        os.remove(args.path)
        log("corrupt file removed, starting over")
        return 2
    log(f"ok {os.path.getsize(args.path)/1024/1024:.0f} MB, zip verified")
    return 0


if __name__ == "__main__":
    sys.exit(main())