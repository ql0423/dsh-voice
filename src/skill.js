/**
 * 内置 skill：视频旁白工作流。
 *
 * 作用不是"教模型怎么调工具"，而是把一条容易走歪的流程钉死：
 * 做视频配音时，音色从插件配置来、音频由 voice_narrate 出、秒数从 timing.json 来，
 * 而不是每次临时手搓 edge-tts 脚本、把音色硬编码在脚本里。
 */

export const VOICEOVER_SKILL_NAME = 'video-voiceover'

export const VOICEOVER_SKILL_DESCRIPTION =
  '制作带旁白的视频（宣传片 / 产品片 / 讲解视频 / 短片）时的标准配音流程：读当前音色、批量合成逐行音频、产出 timing.json 给视频管线。' +
  '同一套参考音频也能让这个声音唱歌（voice_cover，SVC 换嗓）。'

export const VOICEOVER_SKILL_WHEN_TO_USE =
  '用户要求制作视频、宣传片、短片、讲解视频，或需要给已有视频配旁白 / 换配音 / 调语速音色时使用；' +
  '用户要求「让某个声音唱一首歌」「翻唱」「把这首歌换成 XX 的声音」时也用（走 voice_cover 一节）。'

export const VOICEOVER_SKILL_CONTENT = `# 视频旁白工作流（dsh-voice）

只要任务里出现"视频 / 宣传片 / 短片 / 口播 / 旁白 / 配音"，配音环节按本规范走。
**不要**再临时写一个 edge-tts / CosyVoice 脚本把音色硬编码进去——那样用户改不了音色，等于白做。

## 硬规则
1. 音色是用户的设置，不是你的审美。做视频前先 \`voice_status\` 看当前配置；
   **不要**擅自换音色 / 改语速。用户说"换个声音 / 快一点 / 男声 / 用我的声音"时才 \`voice_set\`。
2. 所有旁白音频必须由 \`voice_narrate\` 生成，输出到视频工程的 audio 目录
   （例如 \`<工程>/audio\`），文件名保持默认 \`line01.mp3, line02.mp3…\`。
3. 视频每一场的时长必须来自 \`timing.json\` 里对应的 \`seconds\`，
   不要按字数拍脑袋估时长——口播和画面对不上，用户一眼就能看出来。
4. 文案改了就必须整片重合成；不要复用旧音频，否则字幕/画面和声音会错位。
5. 引擎由用户选（edge / cosyvoice / http）。**不要**为了"效果好"擅自切到 CosyVoice：
   它要占显卡、首次加载慢；用户明确要克隆音色或已在 cosyvoice 上时才走那套。

## 步骤
1. **看配置**：\`voice_status\`。它同时告诉你引擎、音色、环境、以及 CosyVoice 服务是否就绪。
   - engine=edge：确认 Python 有 edge-tts；
   - engine=cosyvoice：确认服务在跑（没跑就 \`voice_service({action:"start"})\`，等它加载完），
     再确认参考音频存在（\`voice_ref_list\`）；
   - engine=http：确认 endpoint 可访问。
   用户没指定音色就沿用当前配置；用户指定了风格（"活泼一点""沉稳大叔音"），
   先 \`voice_list\` 挑候选，必要时 \`voice_preview\` 试听，再 \`voice_set\`。
2. **写口播稿**：一句一行，短句推进；每行对应一个镜头。中文一行建议 15–35 字，
   超过 40 字拆行。数字、英文缩写按"念出来"的写法（"UIA" 写成"U I A"或"控件树"）。
3. **合成**：\`voice_narrate({ lines, outDir: "<工程>/audio" })\`。
   返回里会带每行秒数、音频目录、timing.json 绝对路径。
4. **排片**：读 timing.json，按 \`lines[].seconds\` 决定每场时长（可加 0.2–0.3s 气口、
   末场加 1–2s 收尾）。渲染每场 → 拼接 → 混背景音乐。
5. **混音**：旁白为主线，BGM 压到 -18 ~ -22 dB（大约 volume 0.1–0.15），
   整体响度对齐 -16 LUFS；片尾做 2–3s 淡出。
6. **交付**：给出成片路径 + 总时长 + 用了什么音色；如需换配音，只重跑第 3–5 步。

## CosyVoice 克隆（用户要"我的声音 / 某个人的声音"时）
- 参考音频要求：5–15 秒、单人、无背景音乐、无回声；**文本必须与音频逐字一致**。
- 导入：\`voice_ref_add({ path, name, promptText })\`；已有素材用 \`voice_ref_list\` 查 id。
- 选模式（\`voice_set engine=cosyvoice cosyvoiceMode=...\`）：
  - \`clone\`：用参考音频克隆音色（最常用）；
  - \`instruct\`：克隆 + 一句指令控制方言/情绪/语速，如"用四川话说这句话""语气兴奋一点"；
  - \`sft\`：模型自带说话人，不需要参考音频；
  - \`cross_lingual\`：参考音频说中文，合成外语。
- 服务：\`voice_service({action:"status"})\` 看状态，\`start\` 拉起，\`stop\` 释放显存。
  日志默认在 \`$DSH_HOME/voice/cosyvoice.log\`，启动失败先看它。
- 显存：8G 卡建议 fp16（默认开）；同时跑别的模型容易 OOM，用完可 stop。
- 输出格式：CosyVoice 吐 wav，插件会用 ffmpeg 统一转 mp3；转码失败则保留 wav，
  timing.json 的 \`file\` 字段永远是真实文件名，排片按它找文件。

## 常见坑
- \`outDir\` 写错：音频散落在默认目录，视频脚本找不到。始终显式传视频工程的 audio 目录。
- 改了 \`prefix\` 却还用旧 \`build_video.py\`：脚本按前缀拼文件名，前缀必须一致。
- ffprobe 缺失：时长会按 48kbps 估算，误差虽小但会影响字幕同步；提示用户装 ffmpeg。
- 不要用 \`voice_say\` 逐句循环代替 \`voice_narrate\`：多句会重复探测 Python、慢很多。
- 试听（\`voice_preview\`）会真的在用户电脑上外放，别在用户没要求时连续试听。
- CosyVoice 首次合成会慢（模型加载 + 预热），别把它当成卡死就反复重试。

## 唱歌（另一条线，别和配音混在一起）

用户要「让某个声音唱歌」时用 \`voice_cover\`，不要用 \`voice_narrate\`。
两者共用同一份参考音频（同一份 refs），但引擎完全不同：

| | 输入 | 决定旋律的 | 工具 |
|---|---|---|---|
| 说话配音 | 文本 | 模型自己 | voice_narrate |
| 唱歌换嗓 | 一首歌 | 原唱（保留旋律与节奏） | voice_cover |

前置：Seed-VC 仓库 + demucs + 一段 5–15 秒参考音频（\`voice_ref_add\` 导入）。
\`voice_status\` 最后一行会显示唱歌引擎是否就绪。

一句调用就够：

\`\`\`
voice_cover({ song: "歌.mp3", ref: "参考音频id" })
\`\`\`

它自动做完：分离人声 → 换嗓 → 与伴奏混合 → 出 mp3。

调参的判断：

- **跟着伴奏跑调** → 调 \`semitones\`（先试 ±1，别一次改很多）
- **人声发沙、有金属感** → 变调降太多了，或者源本身质量差
- **太慢** → 降 \`steps\`（默认 30，先试 20）
- **源已经是纯人声** → \`noSep: true\` 跳过分离，省一大截显存

坑：

- 带伴奏的参考音频会把伴奏混进音色里，怎么混都盖不掉；
- 参考是"说话"而不是"唱"时，量的基频偏低，整首歌会偏；
- 8G 显存跑分离会 OOM（峰值 8.9G），\`noSep\` 或先用别的工具分好。
`