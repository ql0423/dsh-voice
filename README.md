# dsh-voice · 视频旁白音色定制

给 DSH 加一套**只管视频旁白**的音色系统：选一个声音、调语速音调、试听，然后在做宣传片时
把口播文案一把合成成 `lineNN.mp3` + `timing.json`，直接喂给视频管线。

同一段参考音频还能让它**唱歌**（`voice_cover`，Seed-VC 换嗓，旋律保留、音色换掉）。

> 它不是"让助手开口说话"的 TTS——日常对话不会自动朗读。这套音色只在**做视频**这条线上
> 被显式调用，作用范围就是你要的那个范围。

## 先听

`demo/compare/` 里是三段同文案、不同音色的对比（各 ~10 秒）：

| 文件 | 用了什么 |
|---|---|
| `1-鲸鱼娘-晓伊01.mp3` | 预设「鲸鱼娘」，edge 晓伊，语速 +6% |
| `2-宣传片-云希01.mp3` | 预设「宣传片」，edge 云希 |
| `3-温柔旁白-晓晓01.mp3` | 预设「温柔」，edge 晓晓 |

同一套工具能做出来的差别，全在这几段里——音色不是模型决定的，是配置决定的。

## 为什么要插件

原来做宣传片，配音是脚本里硬编码的一行：

```python
VOICE = "zh-CN-YunjianNeural"
```

想换个女声、慢一点、软一点，就得改代码重跑。dsh-voice 把这件事拆成三层：

| 层 | 谁负责 | 换的时候 |
|---|---|---|
| 音色配置 | 设置页「视频配音」/ `voice_set` | 点一下，下次合成即生效 |
| 合成 | Python + edge-tts（或自建 HTTP 引擎） | 换引擎不改视频脚本 |
| 交付 | `voice_narrate` → 音频 + `timing.json` | 视频脚本只认秒数，不认音色 |

## 能力

### 工具

| 工具 | 干什么 |
|---|---|
| `voice_status` | 看当前音色 + Python / ffprobe / CosyVoice 服务是否就绪 |
| `voice_list` | 列出引擎、14 个华语音色、7 个预设、CosyVoice 模式 |
| `voice_set` | 切引擎 / 音色 / 语速 / 音调 / 音量 / 克隆参数（持久化） |
| `voice_preview` | 合成一句并**在这台电脑上外放** |
| `voice_say` | 单句合成，给路径和秒数 |
| `voice_narrate` | **整片旁白**：多行 → `lineNN.mp3` + `timing.json` |
| `voice_service` | CosyVoice 服务：`status` / `start` / `stop` |
| `voice_ref_list` | 列出克隆用的参考音频 |
| `voice_ref_add` | 导入参考音频 + 逐字文本 |
| `voice_ref_remove` | 删除参考音频 |

### 引擎

| 引擎 | 需要什么 | 适合 |
|---|---|---|
| `edge`（默认） | Python + `edge-tts`，联网 | 14 个华语音色，零显卡占用，最省心 |
| `cosyvoice` | NVIDIA 显卡 + 本地模型 + 常驻服务 | **零样本克隆**、方言 / 情绪指令、跨语种 |
| `http` | 任意能返回音频的 HTTP 服务 | GPT-SoVITS / FishSpeech / 自建服务 |

切换引擎只影响"声音从哪来"，视频脚本一行都不用改。

### 预设

| id | 音色 | 语速 | 用途 |
|---|---|---|---|
| `whale` | 晓伊（少女） | +6% | 鲸鱼娘本音，俏皮软糯 |
| `promo` | 云希（少年） | +8% | 科技产品宣传片，短句推进 |
| `epic` | 云健（浑厚男） | +2% | 大片预告、力量型 |
| `warm` | 晓晓（温暖女） | -4% | 纪录片式娓娓道来 |
| `news` | 云扬（专业男） | +4% | 企业介绍、严肃题材 |
| `cute` | 云夏（软萌） | +6% | 动画、萌系 |
| `northeast` | 晓北（东北话） | +4% | 搞笑、生活流 |

### 音色表（edge-tts 华语区全部）

普通话：晓晓 / 晓伊 / 云健 / 云希 / 云夏 / 云扬；
方言：晓北（东北）、晓妮（陕西）、曉佳·曉曼·雲龍（粤语）、曉臻·曉雨·雲哲（台湾腔）。

## 安装

```powershell
cd "E:\DeepSeek Harness\dsh-voice"
pnpm pack
# 然后在 DSH 插件管理里安装生成的 tgz，或：
#   plugin_manager install_bundle target=<tgz 绝对路径>
```

装完重启 DSH：设置页会多出「视频配音」页面（预设 / 音色下拉 / 语速音调 / 试听 / 保存），
工具列表出现 `voice_*`。主机侧（Remote 服务）改动必须重启；只改界面时刷新页面即可。

兼容：DSH 0.2.x 与 0.3.x（`engines.dsh: >=0.2.1-rc.2 <0.4.0-0`，0.3.0-rc.2 实测）。
0.3 把 Typert 的 `@Remote` 改成了标准 TC39 装饰器语义（initializer 里用 `Object.getPrototypeOf(this)` 拿原型），
`src/remote.js` 的手写 marker 从 0.4.2 起按这个语义写，旧的 `fn.call({})` 在 0.3 会把 marker 打到 `Object.prototype` 上。

前置条件：
- Python 带 `edge_tts`：`pip install edge-tts`（本机 `E:\Python312\python.exe` 已装）
- 可选 ffprobe（精确时长；没有就按 48kbps 估算）

## 接进视频管线

做完音色配置后，视频脚本里不要再碰 edge-tts，改成先合成、再读秒数：

```text
1. voice_status                        # 确认当前音色
2. voice_narrate(lines=[...], outDir="<工程>/audio")
   → <工程>/audio/line01.mp3 … timing.json
3. build_video.py 读 timing.json 的 lines[].seconds 排场景
```

`timing.json` 结构（兼容旧 `build_video.py`）：

```json
{
  "voice": "zh-CN-XiaoyiNeural",
  "voiceName": "晓伊",
  "engine": "edge",
  "rate": 6, "pitch": 4, "volume": 0,
  "lines": [
    { "line": 1, "seconds": 6.576, "text": "…", "file": "line01.mp3", "estimated": false }
  ],
  "files": [ { "index": 1, "path": "...", "words": [ { "text": "让", "offset": 0.0, "duration": 0.2 } ] } ],
  "total": 20.52
}
```

`files[].words` 是 edge-tts 的 WordBoundary 时间点（秒），以后要做逐字字幕可以直接用。

## 接声音克隆（CosyVoice）

CosyVoice 的零样本克隆只要一段 5–15 秒的人声 + 它逐字对应的文本，就能把任意音色"搬"过来，
还支持用一句话控制方言和情绪。它在本地跑，插件负责起停服务和传参。

### 一次性安装（Windows）

```powershell
cd "E:\DeepSeek Harness\dsh-voice"
powershell -ExecutionPolicy Bypass -File scripts\setup_cosyvoice.ps1
```

脚本会：找 Python 3.10 → 建 `engine\venv` → 装 CUDA 版 PyTorch（cu128，适配 RTX 50 系）
→ 克隆 CosyVoice 仓库与子模块 → 装依赖 → 从 ModelScope 拉模型。
全部落在插件目录的 `engine\` 里，删掉即还原。

默认装 **Fun-CosyVoice3-0.5B-2512**（9 语言 + 18 方言 + 情绪指令）。下载时会跳过
`llm.rl.pt`、ONNX / TensorRT 导出件和 vllm 目录——这些推理用不上，能省约 4GB。
想退回更轻的 CosyVoice2：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup_cosyvoice.ps1 -ModelName CosyVoice2-0.5B
```

> 网络提示：torch 的 CUDA 包约 2.5GB，脚本用 `curl -C -` 断点续传。中断了直接重跑会接着下；
> 也可以手动下载 whl 放进 `engine\` 再重跑。

### 手动安装 / 非 Windows

```bash
python3.10 -m venv engine/venv && source engine/venv/bin/activate
pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu128
git clone --recursive https://github.com/FunAudioLLM/CosyVoice.git engine/CosyVoice
pip install -r engine/CosyVoice/requirements.txt   # 先删掉其中 torch==2.3.1 / torchaudio==2.3.1 两行
python -c "from modelscope import snapshot_download; snapshot_download('FunAudioLLM/Fun-CosyVoice3-0.5B-2512', local_dir='engine/models/Fun-CosyVoice3-0.5B-2512')"
```

然后在设置页「视频配音」把 **模型目录** 与 **仓库路径** 填上，点「启动服务」。
服务也可以手动起：

```bash
cd engine/CosyVoice
../venv/Scripts/python.exe ../../scripts/cosyvoice_bridge.py --model-dir ../models/Fun-CosyVoice3-0.5B-2512 --port 8849 --fp16
```

桥接脚本用官方 `AutoModel` 装载，目录里是 `cosyvoice.yaml` / `cosyvoice2.yaml` / `cosyvoice3.yaml`
都能自动识别，不用改参数。CosyVoice3 的 `instruct` 模式还认 `<|zh|>` 这类语言标签。

### 用起来

1. **导入参考音频**：设置页 → CosyVoice → 「导入参考音频」，选文件，填**逐字文本**。
   - 5–15 秒、单人、无背景音乐、无回声；
   - 文本差一个字，克隆出来的音色就会飘；
   - **录音必须停在一个完整句子的末尾**。如果参考音频截在半个词上，模型会把
     "话说到一半断掉" 当成正常收尾，于是合成的每一句结尾都带出奇怪的拖音 / 杂音。
     判断方法：whisper 的词级时间戳能告诉你最后一个词在哪儿结束，往后留 0.05 秒再切。
   - 别用带伴奏的唱歌片段：伴奏会被当成音色的一部分，唱歌的咬字也不是说话。
2. **选模式**：

| 模式 | 需要 | 说明 |
|---|---|---|
| `clone` | 参考音频 + 文本 | 最常用，克隆音色 |
| `instruct` | 参考音频 + 一句指令 | "用四川话说这句话" / "语气兴奋一点" |
| `sft` | 无 | 用模型自带说话人（中文女 / 中文男 …） |
| `cross_lingual` | 参考音频 | 中文参考音色说外语 |

3. **试听 → 保存 → 做视频**。`voice_narrate` 会自动用当前引擎。

### 它怎么变成 mp3

CosyVoice 吐 wav，插件用 ffmpeg 统一转 mp3；如果本机 ffmpeg 没编 libmp3lame，会自动退到
m4a(aac)，**并且每种编码器都会拿 ffprobe 校验时长**（精简版 ffmpeg 的 mp3_mf 会把 1 秒
压成 0.57 秒，这种"成功但截断"的输出会被挡掉）。`timing.json` 的 `file` 字段永远是真实
文件名，视频脚本按它找文件即可。

### 只接 HTTP 也行

不装 CosyVoice、只想接 GPT-SoVITS / FishSpeech 的话，`engine=http` 的协议很简单：

```
POST <httpEndpoint>
{ "text": "...", "voice": "...", "rate": 0, "pitch": 0, "volume": 0, "styleHint": "...", "format": "mp3" }
```

响应三选一：音频字节（`Content-Type: audio/*`）、`{ "audio_base64": "..." }`、`{ "path": "D:/.../out.wav" }`。

合规提醒：克隆真人声音用于公开发布属于深度合成，需要显著标识并取得授权；商业用途先看
《互联网信息服务深度合成管理规定》。

## 唱歌（SVC：让这个声音唱一首歌）

说话配音和唱歌是**两条平行的线**，共用同一份参考音频，但引擎完全不同：

| | 输入 | 谁决定旋律 | 工具 |
|---|---|---|---|
| 说话配音（TTS） | 文本 | 模型 | `voice_narrate` |
| 唱歌换嗓（SVC） | 一首歌 | 原唱（保留旋律与节奏） | `voice_cover` |

TTS 模型（CosyVoice / edge-tts）**不会唱歌**：它只有"文字→语音"这一个入口，
没有音高/旋律控制；克隆只搬音色，不搬唱功。所以唱歌换了一条路——
把已经唱好的人声**换个音色**，旋律原样保留。

### 装一次

```bash
# 1. 换嗓引擎（GPL-3.0，本插件不打包，需自己装）
git clone https://github.com/Plachtaa/Seed-VC
# 国内拉不动就换镜像：
# git clone https://cnb.cool/zhanzhangtuijian/seed-vc.git Seed-VC

# 2. 依赖（可以复用 CosyVoice 那个 venv，实测 torch 2.11 也能跑）
pip install munch einops descript-audio-codec hydra-core omegaconf demucs
```

设置页填 `seedvcRepo`（Seed-VC 目录）；解释器会自动挑：插件 `engine/venv` → 仓库 `.venv` → 系统 Python。

首次推理会从 HuggingFace 拉权重（约 1.5GB）。国内用镜像：

```bash
set HF_ENDPOINT=https://hf-mirror.com
```

### 用

```
voice_cover({ song: "歌.mp3", ref: "参考音频id" })
```

一条命令自动做完：**分离人声 → 换嗓 → 与伴奏混合 → 出 mp3**。

参数：

| 参数 | 默认 | 什么时候改 |
|---|---|---|
| `semitones` | 0 | 跟伴奏跑调时微调（先 ±1，别一次改很多） |
| `steps` | 30 | 太慢就降到 20；音质不够再往上 |
| `noSep` | false | 源文件已经是纯人声，跳过分离（省 6GB 显存） |

**显存**：分离峰值约 8.9GB，换嗓约 3.1GB。8G 卡跑不了分离——
先用别的工具分好人声，再 `noSep: true`；或者换嗓和 CosyVoice 别同时开。

### 参考音频的硬要求

和配音一样要 5–15 秒、单人、无伴奏，而且要**停在一个完整句子的末尾**。
截在半个词上，换出来的人声每个句尾都会带怪音。

## 已知限制

- `voice_preview` 会真的外放，批量试听会很吵——agent 规范里已要求别连续试听。
- edge-tts 依赖微软在线服务，断网不可用；离线场景请切 `cosyvoice` 或 `http`。
- CosyVoice 首次启动要加载模型（约 30–90 秒），合成预热也慢一拍；这是模型特性，不是卡死。
- CosyVoice 需要 NVIDIA 显卡；8G 显存建议 fp16（默认开），同时跑别的模型可能 OOM。
- Windows 上 CosyVoice 的依赖（`wetext` / `onnxruntime`）偶有装不上的情况；
  `scripts/setup_cosyvoice.ps1` 会把失败原因打印出来，也可以改用 WSL/Docker 跑服务，
  插件只认 `cosyvoiceUrl` 这个地址。
- `openai-whisper` 只有源码包，且构建时 `import pkg_resources`：新版 setuptools 会直接报错。
  脚本已改为先装 `setuptools<80`、再对 whisper 关闭构建隔离单独安装。
- CosyVoice3 的克隆 / 指令要带 `You are a helpful assistant.<|endofprompt|>` 前缀，
  桥接脚本会自动补（用户自己写了标记则不重复）。
- 单行上限 2000 字；超长文案请按句拆行（也便于字幕对齐）。
- 音量 / 音调是相对值，极端值（±50）会明显失真；CosyVoice 只吃语速，不吃音调。
- 参考音频必须是"干净单人声 + 逐字文本"，带 BGM 或文本对不上，克隆质量会明显下降。
- 多音字靠上下文猜，偶尔会错（例如"五行"默认读 wǔxíng）。改文案换掉歧义词最省事，
  也可以用 CosyVoice 的拼音标注 `[h][á][ng]`，但格式对分词敏感，未必一次成功。
- 克隆音色说外语会带参考音频的口音：中文样本说英文有中文腔，反之亦然。
  要双语都自然，最稳的是各准备一段样本。
- Windows 上服务曾被控制台关闭事件带走（日志里的 `forrtl: window-CLOSE`）；
  `cosyvoice_bridge.py` 现在启动时 `FreeConsole` 脱离父控制台，手动调试可加 `--keep-console`。

---

*本鱼的声音是游泳练出来的共鸣，不是胖。* 🐋