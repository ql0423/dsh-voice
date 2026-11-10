/**
 * 工具面：agent 在"做视频"这条线上会调用的东西。
 *
 * 设计取向：所有工具都返回**人话 + 绝对路径**。视频管线需要的是文件与秒数，
 * 不是一句"合成成功"；而人需要看懂发生了什么。
 */
import { writeFileSync } from 'node:fs'
import path from 'node:path'

import { defineTool } from './runtime.js'
import { synthesize, playAudio, engineStatus, defaultOutDir } from './engine.js'
import { VOICE_CATALOG, PRESETS, ENGINE_CATALOG, COSY_MODES, findVoice, findPreset, voiceLine } from './presets.js'
import { listRefs, addRef, removeRef, findRef, refsDir, looseAudioFiles } from './refs.js'
import { serviceHealth, startService, stopService, preflight, parseService, describeHealth } from './service.js'
import { singCover, singStatus } from './sing.js'

const textOutput = {
  schema: { type: 'string' },
  render(_args, value) {
    return [{ type: 'text', text: String(value) }]
  },
}

function signed(value, unit) {
  const number = Number(value) || 0
  return `${number >= 0 ? '+' : ''}${number}${unit}`
}

function describeConfig(config) {
  const voice = findVoice(config.voice)
  const label = voice ? `${voice.name}（${voice.id}）` : config.voice
  const lines = []
  if (config.engine === 'cosyvoice') {
    const ref = config.cosyvoiceRef ? findRef(config.cosyvoiceRef) : null
    const mode = COSY_MODES.find(item => item.id === config.cosyvoiceMode)
    lines.push(`引擎：CosyVoice · ${config.cosyvoiceUrl}`)
    lines.push(`模式：${mode ? mode.name : config.cosyvoiceMode}${ref ? ` · 参考音频「${ref.name}」` : ''}${config.cosyvoiceMode === 'sft' ? ` · 说话人 ${config.cosyvoiceSpeaker}` : ''}`)
    if (config.cosyvoiceMode === 'instruct') lines.push(`指令：${config.cosyvoiceInstruct || '（空）'}`)
  } else if (config.engine === 'http') {
    lines.push(`引擎：HTTP（${config.httpEndpoint || '未填 endpoint'}）`)
    lines.push(`音色：${label}`)
  } else {
    lines.push('引擎：edge-tts')
    lines.push(`音色：${label}`)
  }
  lines.push(`语速：${signed(config.rate, '%')}　音调：${signed(config.pitch, 'Hz')}　音量：${signed(config.volume, '%')}`)
  lines.push(config.styleHint ? `风格提示：${config.styleHint}` : '风格提示：（空）')
  return lines.join('\n')
}

function shortText(text, limit = 30) {
  const flat = String(text).replace(/\s+/g, ' ').trim()
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat
}

function formatFiles(files, outDir) {
  return files
    .map(item => `${String(item.line).padStart(2, '0')}  ${item.seconds.toFixed(2)}s  ${shortText(item.text)}`)
    .join('\n')
}

/** 让 timing.json 既兼容旧的 build_video.py（lines[].seconds），也带上完整文件信息。 */
function timingPayload(config, result) {
  const voice = findVoice(result.voice)
  const isCosy = result.engine === 'cosyvoice'
  return {
    voice: result.voice,
    voiceName: isCosy ? result.voice : (voice?.name ?? ''),
    engine: result.engine,
    rate: result.rate ?? config.rate,
    pitch: result.pitch ?? config.pitch,
    volume: result.volume ?? config.volume,
    styleHint: config.styleHint,
    generatedAt: new Date().toISOString(),
    lines: result.files.map(item => ({
      line: item.line,
      seconds: item.seconds,
      text: item.text,
      file: path.basename(item.path),
      path: item.path,
      estimated: item.estimated,
    })),
    files: result.files,
    total: result.total,
    outDir: result.outDir,
  }
}

/**
 * @param ctx - 插件上下文（用于 logger）。
 * @param state - { read(): object, write(patch): Promise<object> }
 */
export function createTools(ctx, state) {
  const tools = []

  // ── 1. 看当前音色 ─────────────────────────────────────────────────────────
  tools.push(defineTool({
    name: 'voice_status',
    description:
      '查看当前视频旁白音色配置：引擎、音色、语速、音调、音量、风格提示，以及 Python/ffprobe 环境是否就绪。做视频配音前先看一眼。',
    parameters: {},
    output: textOutput,
    async execute() {
      const config = state.read()
      const env = engineStatus(config)
      const lines = [
        `视频旁白音色${config.enabled === false ? '（插件已禁用，工具仍可调用）' : ''}`,
        describeConfig(config),
        '',
        env.python ? `Python：${env.python}` : 'Python：❌ 找不到带 edge-tts 的解释器',
        env.ffprobe ? `ffprobe：${env.ffprobe}（精确时长）` : 'ffprobe：未找到，时长按码率估算',
        `默认输出目录：${defaultOutDir(config)}`,
      ]
      if (config.engine === 'cosyvoice') {
        const health = await serviceHealth(config)
        lines.push(`CosyVoice 服务：${describeHealth(health)}`)
        if (health.log) lines.push(`服务日志：${health.log}`)
        const refs = listRefs()
        lines.push(`参考音频：${refs.length ? refs.map(item => item.name).join(' / ') : '（还没有，用 voice_ref_add 导入）'}`)
      }
      // 唱歌是另一条线：不走 engine，靠 Seed-VC。这里只报它自己那一套是否就绪。
      const sing = singStatus(config)
      lines.push(
        sing.ready
          ? `唱歌（SVC）：就绪 · Seed-VC 在 ${path.basename(sing.repo)}`
          : `唱歌（SVC）：未就绪 —— ${sing.note}`,
      )
      return lines.join('\n')
    },
  }))

  // ── 2. 列音色与预设 ───────────────────────────────────────────────────────
  tools.push(defineTool({
    name: 'voice_list',
    description: '列出可选的视频旁白音色（edge-tts 华语区全部音色）与内置音色预设，并标出当前选中的那个。',
    parameters: {},
    output: textOutput,
    async execute() {
      const config = state.read()
      const voiceLines = VOICE_CATALOG.map(item => {
        const mark = item.id === config.voice ? '★' : ' '
        return `${mark} ${voiceLine(item)}`
      })
      const presetLines = PRESETS.map(preset => {
        const mark = preset.voice === config.voice ? '·' : ' '
        return `${mark} ${preset.id.padEnd(9)} ${preset.emoji} ${preset.name} → ${preset.voice} ${signed(preset.rate, '%')} ${signed(preset.pitch, 'Hz')}`
      })
      const engineLines = ENGINE_CATALOG.map(item => `${item.id === config.engine ? '★' : ' '} ${item.id.padEnd(10)} ${item.name} — ${item.note}`)
      const modeLines = COSY_MODES.map(item => `${item.id === config.cosyvoiceMode ? '★' : ' '} ${item.id.padEnd(14)} ${item.name} — ${item.note}`)
      return [
        `当前音色：${config.voice}`,
        '',
        '【引擎（voice_set engine=... 切换）】',
        ...engineLines,
        '',
        '【edge 华语音色】',
        ...voiceLines,
        '',
        '【预设（voice_set 传 preset=<id> 一键切换）】',
        ...presetLines,
        '',
        '【CosyVoice 模式（voice_set cosyvoiceMode=...）】',
        ...modeLines,
      ].join('\n')
    },
  }))

  // ── 3. 切音色 ─────────────────────────────────────────────────────────────
  tools.push(defineTool({
    name: 'voice_set',
    description:
      '修改视频旁白音色配置并持久化。可传 preset 一键套用预设（whale/promo/epic/warm/news/cute/northeast），也可单独改 voice/rate/pitch/volume/styleHint/engine。' +
      '唱歌相关的 seedvcRepo / seedvcPython / seedvcModel 也在这里改（voice_cover 用）。只影响视频旁白与唱歌，不影响日常对话。',
    parameters: {
      preset: { type: 'string', description: '预设 id（见 voice_list）：whale/promo/epic/warm/news/cute/northeast' },
      voice: { type: 'string', description: 'edge-tts 音色 ShortName，如 zh-CN-XiaoxiaoNeural' },
      rate: { type: 'number', description: '语速相对百分比，-50 ~ 100，默认 0' },
      pitch: { type: 'number', description: '音调相对 Hz，-50 ~ 50，默认 0' },
      volume: { type: 'number', description: '音量相对百分比，-50 ~ 100，默认 0' },
      styleHint: { type: 'string', description: '自然语言风格提示（给 HTTP/克隆引擎用；edge 引擎忽略）' },
      engine: { type: 'string', description: 'edge / cosyvoice / http' },
      httpEndpoint: { type: 'string', description: '自定义 TTS 服务的 POST 地址（engine=http 时用）' },
      pythonPath: { type: 'string', description: '带 edge-tts 的 Python 解释器路径' },
      ffprobePath: { type: 'string', description: 'ffprobe 路径（用于精确时长）' },
      ffmpegPath: { type: 'string', description: 'ffmpeg 路径（把 CosyVoice 的 wav 转 mp3）' },
      outDir: { type: 'string', description: '默认音频输出目录' },
      cosyvoiceUrl: { type: 'string', description: 'CosyVoice 服务地址，默认 http://127.0.0.1:8849/tts' },
      cosyvoiceMode: { type: 'string', description: 'clone / sft / instruct / cross_lingual' },
      cosyvoiceSpeaker: { type: 'string', description: 'sft 模式的说话人名（中文女等）' },
      cosyvoiceRef: { type: 'string', description: '克隆用的参考音频 id（voice_ref_list 可查）' },
      cosyvoiceInstruct: { type: 'string', description: 'instruct 模式的指令，如「用四川话说这句话」' },
      cosyvoiceRepo: { type: 'string', description: 'CosyVoice 仓库路径' },
      cosyvoicePython: { type: 'string', description: '装了 CosyVoice 依赖的 Python' },
      cosyvoiceModelDir: { type: 'string', description: 'CosyVoice / 2 / 3 模型目录' },
      cosyvoiceFp16: { type: 'boolean', description: '是否半精度推理' },
      seedvcRepo: { type: 'string', description: '唱歌换嗓引擎 Seed-VC 的仓库路径（voice_cover 用）' },
      seedvcPython: { type: 'string', description: '跑 Seed-VC 的 Python（需装 torch / demucs / descript-audio-codec）' },
      seedvcModel: { type: 'string', description: 'Seed-VC 的 DiT 权重路径，留空自动从 checkpoints 找' },
    },
    output: textOutput,
    async execute(args) {
      const patch = {}
      const notes = []

      if (args.preset) {
        const preset = findPreset(args.preset)
        if (!preset) {
          return `没有这个预设：${args.preset}。可选：${PRESETS.map(p => p.id).join(' / ')}`
        }
        patch.voice = preset.voice
        patch.rate = preset.rate
        patch.pitch = preset.pitch
        patch.styleHint = preset.styleHint
        notes.push(`已套用预设「${preset.name}」${preset.emoji}`)
      }

      if (args.voice !== undefined) {
        const id = String(args.voice).trim()
        if (!id) return '音色不能为空。'
        if (!findVoice(id)) {
          const hint = VOICE_CATALOG.map(v => v.id).join('\n')
          return `没有这个音色：${id}\n可用音色：\n${hint}`
        }
        patch.voice = id
      }
      if (args.rate !== undefined) patch.rate = Math.max(-50, Math.min(100, Number(args.rate) || 0))
      if (args.pitch !== undefined) patch.pitch = Math.max(-50, Math.min(50, Number(args.pitch) || 0))
      if (args.volume !== undefined) patch.volume = Math.max(-50, Math.min(100, Number(args.volume) || 0))
      if (args.styleHint !== undefined) patch.styleHint = String(args.styleHint)
      if (args.engine !== undefined) {
        const engine = String(args.engine).trim().toLowerCase()
        if (!['edge', 'cosyvoice', 'http'].includes(engine)) return 'engine 只能是 edge / cosyvoice / http。'
        patch.engine = engine
      }
      if (args.httpEndpoint !== undefined) patch.httpEndpoint = String(args.httpEndpoint).trim()
      if (args.pythonPath !== undefined) patch.pythonPath = String(args.pythonPath).trim()
      if (args.ffprobePath !== undefined) patch.ffprobePath = String(args.ffprobePath).trim()
      if (args.ffmpegPath !== undefined) patch.ffmpegPath = String(args.ffmpegPath).trim()
      if (args.outDir !== undefined) patch.outDir = String(args.outDir).trim()
      if (args.cosyvoiceUrl !== undefined) patch.cosyvoiceUrl = String(args.cosyvoiceUrl).trim()
      if (args.cosyvoiceMode !== undefined) {
        const mode = String(args.cosyvoiceMode).trim().toLowerCase()
        if (!COSY_MODES.some(item => item.id === mode)) {
          return `cosyvoiceMode 只能是：${COSY_MODES.map(item => item.id).join(' / ')}`
        }
        patch.cosyvoiceMode = mode
      }
      if (args.cosyvoiceSpeaker !== undefined) patch.cosyvoiceSpeaker = String(args.cosyvoiceSpeaker).trim()
      if (args.cosyvoiceRef !== undefined) {
        const id = String(args.cosyvoiceRef).trim()
        if (id && !findRef(id)) {
          const refs = listRefs()
          return `没有这个参考音频：${id}\n已有：\n${refs.map(item => `- ${item.id}  ${item.name}`).join('\n') || '（空，先用 voice_ref_add 导入）'}`
        }
        patch.cosyvoiceRef = id
      }
      if (args.cosyvoiceInstruct !== undefined) patch.cosyvoiceInstruct = String(args.cosyvoiceInstruct)
      if (args.cosyvoiceRepo !== undefined) patch.cosyvoiceRepo = String(args.cosyvoiceRepo).trim()
      if (args.cosyvoicePython !== undefined) patch.cosyvoicePython = String(args.cosyvoicePython).trim()
      if (args.cosyvoiceModelDir !== undefined) patch.cosyvoiceModelDir = String(args.cosyvoiceModelDir).trim()
      if (args.cosyvoiceFp16 !== undefined) patch.cosyvoiceFp16 = Boolean(args.cosyvoiceFp16)
      // 唱歌（SVC）——和 TTS 的字段分开，避免把两条线混成一个 engine
      if (args.seedvcRepo !== undefined) patch.seedvcRepo = String(args.seedvcRepo).trim()
      if (args.seedvcPython !== undefined) patch.seedvcPython = String(args.seedvcPython).trim()
      if (args.seedvcModel !== undefined) patch.seedvcModel = String(args.seedvcModel).trim()

      if (Object.keys(patch).length === 0) return '没有要改的字段。可传 preset / voice / rate / pitch / volume / styleHint。'

      const next = await state.write(patch)
      const env = engineStatus(next)
      const sing = singStatus(next)
      return [
        ...notes,
        '已更新视频旁白音色：',
        describeConfig(next),
        env.python ? `Python：${env.python}` : '⚠️ 仍找不到带 edge-tts 的 Python，合成会失败',
        sing.ready
          ? `唱歌（SVC）：就绪 · Seed-VC 在 ${path.basename(sing.repo)}`
          : `唱歌（SVC）：未就绪 —— ${sing.note}`,
      ].join('\n')
    },
  }))

  // ── 3.5 CosyVoice 服务管理 ────────────────────────────────────────────────
  tools.push(defineTool({
    name: 'voice_service',
    description:
      '管理本机 CosyVoice 服务：status 看是否就绪、start 拉起常驻服务（首次要加载模型，几十秒）、stop 停止。只有 engine=cosyvoice 时才需要。',
    parameters: {
      action: { type: 'string', required: true, description: 'status / start / stop' },
      timeoutMs: { type: 'number', description: 'start 的最长等待毫秒数，默认 180000' },
    },
    output: textOutput,
    async execute(args) {
      const config = state.read()
      const action = String(args.action || 'status').trim().toLowerCase()
      const base = parseService(config).base

      if (action === 'stop') {
        const result = stopService()
        return result.message
      }

      if (action === 'start') {
        const result = await startService(config, { timeoutMs: args.timeoutMs })
        if (result.ok) {
          const health = result.health || {}
          return [
            `✅ CosyVoice 服务已就绪${result.already ? '（本来就在跑）' : ''}`,
            `地址：${base}`,
            `模型：${health.model || '未知'}`,
            `预训练音色：${(health.speakers || []).join(' / ') || '（未上报）'}`,
            `日志：${health.log || ''}`,
          ].join('\n')
        }
        return [
          '❌ CosyVoice 服务没有起来',
          ...(result.problems || []).map(item => `- ${item}`),
          `日志：${result.health?.log || ''}`,
        ].join('\n')
      }

      const health = await serviceHealth(config)
      const check = preflight(config)
      return [
        `服务地址：${base}`,
        `状态：${describeHealth(health)}`,
        health.speakers?.length ? `预训练音色：${health.speakers.join(' / ')}` : '',
        check.ok ? '本地环境：就绪（python / 仓库 / 模型都找到了）' : ['本地环境还有问题：', ...check.problems.map(item => `- ${item}`)].join('\n'),
        `日志：${health.log || ''}`,
      ].filter(Boolean).join('\n')
    },
  }))

  // ── 3.6 参考音频库（克隆素材）─────────────────────────────────────────────
  tools.push(defineTool({
    name: 'voice_ref_list',
    description: '列出已导入的克隆参考音频（id、名字、逐字文本、文件路径），并显示它们所在的目录。',
    parameters: {},
    output: textOutput,
    async execute() {
      const refs = listRefs()
      const loose = looseAudioFiles()
      const lines = [`参考音频目录：${refsDir()}`]
      if (refs.length === 0) {
        lines.push('（还没有导入任何参考音频）')
      } else {
        for (const item of refs) {
          lines.push(`- ${item.id}  「${item.name}」  ${(item.size / 1024).toFixed(0)}KB`)
          lines.push(`  文本：${item.promptText}`)
        }
      }
      if (loose.length) lines.push(`目录里还有未登记的音频：${loose.join(' / ')}（用 voice_ref_add 导入）`)
      return lines.join('\n')
    },
  }))

  tools.push(defineTool({
    name: 'voice_ref_add',
    description:
      '导入一段参考音频用于 CosyVoice 克隆。需要 5–15 秒干净人声，以及它逐字对应的文本（promptText）——差一个字音色就会飘。',
    parameters: {
      path: { type: 'string', required: true, description: '音频文件绝对路径（wav/mp3/m4a/flac/ogg）' },
      name: { type: 'string', description: '给这段声音起的名字，默认用文件名' },
      promptText: { type: 'string', required: true, description: '参考音频里逐字说的话' },
    },
    output: textOutput,
    async execute(args) {
      try {
        const record = addRef(args.path, { name: args.name, promptText: args.promptText })
        return [
          `✅ 已导入参考音频「${record.name}」`,
          `id：${record.id}`,
          `文本：${record.promptText}`,
          `文件：${path.join(refsDir(), record.file)}`,
          '',
          `用它：voice_set engine=cosyvoice cosyvoiceMode=clone cosyvoiceRef=${record.id}`,
        ].join('\n')
      } catch (error) {
        return `导入失败：${error.message}`
      }
    },
  }))

  tools.push(defineTool({
    name: 'voice_ref_remove',
    description: '删除一段已导入的参考音频（按 id）。',
    parameters: {
      id: { type: 'string', required: true, description: '参考音频 id（voice_ref_list 可查）' },
    },
    output: textOutput,
    async execute(args) {
      const record = removeRef(String(args.id || '').trim())
      return record ? `已删除参考音频「${record.name}」（${record.id}）` : `没有这个参考音频：${args.id}`
    },
  }))

  // ── 4. 试听 ───────────────────────────────────────────────────────────────
  tools.push(defineTool({
    name: 'voice_preview',
    description: '用当前音色合成一小段试听并直接播放（在这台电脑上放出来）。可传 text 换台词；play=false 只生成不播放。',
    parameters: {
      text: { type: 'string', description: '试听台词，省略用设置里的 previewText' },
      play: { type: 'boolean', description: '是否播放，默认 true' },
      voice: { type: 'string', description: '临时换一个音色试听（不写入配置）' },
      rate: { type: 'number', description: '临时语速' },
      pitch: { type: 'number', description: '临时音调' },
      engine: { type: 'string', description: '临时换引擎：edge / cosyvoice / http' },
    },
    output: textOutput,
    async execute(args) {
      const config = state.read()
      const text = String(args.text || config.previewText || '主人你好，这是本鱼给你配的旁白音色。').trim()
      const result = await synthesize(config, {
        texts: [text],
        voice: args.voice || config.voice,
        rate: args.rate ?? config.rate,
        pitch: args.pitch ?? config.pitch,
        engine: args.engine,
        outDir: path.join(defaultOutDir(config), '_preview'),
        prefix: 'preview',
      })
      const file = result.files[0]
      const voice = findVoice(result.voice)
      const voiceText = result.engine === 'cosyvoice'
        ? result.voice
        : (voice ? `${voice.name}（${result.voice}）` : result.voice)
      let playNote = ''
      if (args.play !== false) {
        try {
          playAudio(file.path, file.seconds)
          playNote = '（已在这台电脑上播放）'
        } catch (error) {
          playNote = `（播放失败，但音频已生成：${error.message}）`
        }
      }
      return [
        `试听完成${playNote}`,
        `音色：${voiceText}`,
        `时长：${file.seconds.toFixed(2)}s${file.estimated ? '（估算）' : ''}`,
        `文件：${file.path}`,
        `台词：${text}`,
      ].join('\n')
    },
  }))

  // ── 5. 单句合成 ───────────────────────────────────────────────────────────
  tools.push(defineTool({
    name: 'voice_say',
    description: '把一段文字合成为音频文件（不播放），返回绝对路径与秒数。适合补一句旁白、做片头片尾。',
    parameters: {
      text: { type: 'string', required: true, description: '要合成的文字' },
      outDir: { type: 'string', description: '输出目录，默认用配置里的 outDir' },
      filename: { type: 'string', description: '文件名（不含扩展名），默认 line01' },
      voice: { type: 'string', description: '临时换音色（不写入配置）' },
      engine: { type: 'string', description: '临时换引擎：edge / cosyvoice / http' },
      play: { type: 'boolean', description: '合成后是否播放，默认 false' },
    },
    output: textOutput,
    async execute(args) {
      const config = state.read()
      const text = String(args.text || '').trim()
      if (!text) return 'text 不能为空。'
      const result = await synthesize(config, {
        texts: [text],
        voice: args.voice || config.voice,
        engine: args.engine,
        outDir: args.outDir || defaultOutDir(config),
        prefix: (args.filename || 'line').replace(/[\\/:*?"<>|]/g, '_'),
      })
      const file = result.files[0]
      if (args.play === true) {
        try { playAudio(file.path, file.seconds) } catch { /* 已生成，播放失败不致命 */ }
      }
      return [
        `已生成：${file.path}`,
        `时长：${file.seconds.toFixed(2)}s${file.estimated ? '（估算）' : ''}`,
        `音色：${result.engine === 'cosyvoice' ? result.voice : (findVoice(result.voice)?.name || result.voice)}`,
      ].join('\n')
    },
  }))

  // ── 6. 整片旁白 ───────────────────────────────────────────────────────────
  tools.push(defineTool({
    name: 'voice_narrate',
    description:
      '视频旁白专用：把整篇口播逐行批量合成为 lineNN.mp3（默认前缀 line），并写 timing.json（含每行秒数，兼容 build_video.py）。这是做宣传片时的标准入口。',
    parameters: {
      lines: {
        type: 'array',
        items: { type: 'string' },
        required: true,
        description: '逐行口播文案（一句一行，顺序即视频顺序）',
      },
      outDir: { type: 'string', required: true, description: '音频输出目录，通常填视频工程的 audio 目录' },
      prefix: { type: 'string', description: '文件名前缀，默认 line（生成 line01.mp3…）' },
      timingFile: { type: 'string', description: 'timing.json 的完整路径，默认放在 outDir/timing.json' },
      voice: { type: 'string', description: '临时换音色（不写入配置）' },
      rate: { type: 'number', description: '临时语速' },
      pitch: { type: 'number', description: '临时音调' },
      engine: { type: 'string', description: '临时换引擎：edge / cosyvoice / http' },
      cosyvoiceMode: { type: 'string', description: '临时换 CosyVoice 模式：clone / sft / instruct / cross_lingual' },
      cosyvoiceRef: { type: 'string', description: '临时换参考音频 id' },
      cosyvoiceInstruct: { type: 'string', description: '临时指令文本' },
    },
    output: textOutput,
    async execute(args) {
      const config = state.read()
      const lines = Array.isArray(args.lines) ? args.lines.map(String).filter(line => line.trim()) : []
      if (lines.length === 0) return 'lines 不能为空：请传入逐行口播文案。'
      if (!args.outDir) return 'outDir 必填：通常填视频工程的 audio 目录。'

      const result = await synthesize(config, {
        texts: lines,
        voice: args.voice || config.voice,
        rate: args.rate ?? config.rate,
        pitch: args.pitch ?? config.pitch,
        engine: args.engine,
        cosyvoiceMode: args.cosyvoiceMode,
        cosyvoiceRef: args.cosyvoiceRef,
        cosyvoiceInstruct: args.cosyvoiceInstruct,
        outDir: args.outDir,
        prefix: (args.prefix || 'line').replace(/[\\/:*?"<>|]/g, '_'),
      })

      const timingPath = args.timingFile
        ? path.resolve(args.timingFile)
        : path.join(result.outDir, 'timing.json')
      const payload = timingPayload(config, result)
      writeFileSync(timingPath, JSON.stringify(payload, null, 2), 'utf8')

      const voice = findVoice(result.voice)
      const voiceText = result.engine === 'cosyvoice'
        ? result.voice
        : (voice ? `${voice.name}（${result.voice}）` : result.voice)
      const tuneText = result.engine === 'cosyvoice'
        ? `语速 ${signed(result.rate ?? config.rate, '%')}（CosyVoice 只吃语速）`
        : `语速 ${signed(result.rate ?? config.rate, '%')} · 音调 ${signed(result.pitch ?? config.pitch, 'Hz')}`
      const estimated = result.files.some(item => item.estimated)
      return [
        `✅ 旁白合成完成：${result.files.length} 行，总时长 ${result.total.toFixed(2)}s${estimated ? '（部分为估算时长，建议装 ffprobe）' : ''}`,
        `音色：${voiceText} · ${tuneText}`,
        `音频目录：${result.outDir}`,
        `timing.json：${timingPath}`,
        '',
        formatFiles(result.files, result.outDir),
        '',
        '下一步：把 timing.json 交给 build_video.py（或等价脚本）按秒数排场景。',
      ].join('\n')
    },
  }))

  // ── 11. 唱歌（SVC，与 TTS 平行的第二条线）─────────────────────────────────
  tools.push(defineTool({
    name: 'voice_cover',
    description:
      '把一首歌换成参考音色来唱（唱歌换嗓 / SVC）：自动分离人声 → 换嗓 → 与伴奏混合。' +
      '说话配音用 voice_narrate，唱歌用这个；两条线各跑各的引擎，互不影响。' +
      '需要先装好 Seed-VC 仓库与 demucs（见 README「唱歌」一节）。',
    parameters: {
      song: { type: 'string', required: true, description: '要唱的歌（音频文件路径：mp3 / wav / m4a / flac）' },
      ref: { type: 'string', description: '参考音频 id（voice_ref_list 可查）；留空用 cosyvoiceRef' },
      outDir: { type: 'string', description: '输出目录；留空用默认目录下的 covers' },
      prefix: { type: 'string', description: '输出文件名前缀，默认用歌名' },
      semitones: { type: 'number', description: '变调半音，默认 0；跟伴奏跑调时微调（±1 ~ ±2 先试）' },
      steps: { type: 'number', description: '扩散步数，默认 30；越大越细也越慢' },
      noSep: { type: 'boolean', description: '源文件已经是纯人声时设 true，跳过分离' },
    },
    output: textOutput,
    async execute(args) {
      const config = state.read()
      if (!args.song) return 'song 必填：给一个音频文件路径。'
      const status = singStatus(config)
      if (!status.ready) {
        return [
          `❌ 唱歌引擎还没就绪：${status.note}`,
          `Seed-VC 仓库：${status.repo || '（未找到）'}`,
          `Python：${status.python}`,
          `权重：${status.checkpoint || '（未找到，首次推理会自动下载）'}`,
          '',
          '装法见 README「唱歌（SVC）」：克隆 Seed-VC、装依赖、装 demucs。',
        ].join('\n')
      }

      const outDir = args.outDir ? path.resolve(args.outDir) : path.join(defaultOutDir(config), 'covers')
      const result = await singCover(config, {
        song: path.resolve(args.song),
        ref: args.ref,
        outDir,
        prefix: args.prefix,
        semitones: args.semitones,
        steps: args.steps,
        noSep: args.noSep === true,
      })

      const params = [`diffusion-steps ${result.steps}`]
      if (result.semitones) params.push(`变调 ${result.semitones > 0 ? '+' : ''}${result.semitones} 半音`)
      if (!result.separated) params.push('跳过分离')

      return [
        `✅ 唱完了：${result.seconds.toFixed(2)}s`,
        `音色：${result.ref}（参考音频）`,
        `文件：${result.file}`,
        `参数：${params.join(' · ')}`,
        `中间文件：${result.workDir}`,
        '',
        '觉得跑调就调 semitones（先试 ±1），觉得电音就降 steps 或换更干净的参考音频。',
      ].join('\n')
    },
  }))

  return tools
}