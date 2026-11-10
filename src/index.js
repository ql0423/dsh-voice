/**
 * dsh-voice — 视频旁白音色定制（主机侧）。
 *
 * 形态：单行插件，无独立预设行。状态源是本行 Config（profile 的 cordis.patch.yml
 * 里 `- id: dsh-voice` 的 config 段），字段全部 volatile：写入只改运行时引用，
 * 不触发插件重载，下一句合成就能听到新音色。
 *
 * 边界（这是本插件与"普通 TTS 工具"的区别）：
 *   - 它服务的是**视频旁白**这条线，不是让助手在对话里开口说话；
 *   - 因此没有 systemPrompt 注入、没有自动朗读，只有显式的 voice_* 工具调用；
 *   - 视频管线要的是"逐行音频 + 秒数"，所以核心入口是 voice_narrate → timing.json。
 *
 * 引擎：
 *   - edge（默认）：本机 Python + edge-tts，14 个华语区音色，零成本、零模型；
 *   - http：任意返回音频字节 / audio_base64 / path 的 TTS 服务，用来接
 *     CosyVoice2、BreezyVoice、GPT-SoVITS 这类可克隆音色的本地引擎。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { z as schema } from './runtime.js'
import { createTools } from './tools.js'
import { DEFAULT_SETTINGS } from './presets.js'
import { VideoVoiceRuntime, VIDEO_VOICE_MANIFEST } from './remote.js'
import {
  VOICEOVER_SKILL_NAME,
  VOICEOVER_SKILL_DESCRIPTION,
  VOICEOVER_SKILL_WHEN_TO_USE,
  VOICEOVER_SKILL_CONTENT,
} from './skill.js'

export const name = 'dsh-voice'

export const inject = ['tools', 'skills', 'settings', 'typert']

/** profile 条目 id：cordis.patch.yml 里 `- id: dsh-voice` 必须与此一致。 */
export const ENTRY_ID = 'dsh-voice'

const voiceSchema = schema
  ? schema.object({
    enabled: schema.boolean().default(true).volatile().description('插件总开关（只影响工具提示，不影响已装能力）'),
    engine: schema.union(['edge', 'cosyvoice', 'http']).default('edge').volatile()
      .description('合成引擎：edge = edge-tts；cosyvoice = 本地 CosyVoice 克隆；http = 任意自建 TTS 服务'),
    voice: schema.string().default(DEFAULT_SETTINGS.voice).volatile()
      .description('音色 ShortName，如 zh-CN-XiaoxiaoNeural；用 voice_list 看全部'),
    rate: schema.number().default(0).volatile()
      .description('语速相对百分比：-50 ~ 100，0 为原速，+8 表示快 8%'),
    pitch: schema.number().default(0).volatile()
      .description('音调相对 Hz：-50 ~ 50，0 为原调'),
    volume: schema.number().default(0).volatile()
      .description('音量相对百分比：-50 ~ 100'),
    styleHint: schema.string().default('').volatile()
      .description('自然语言风格提示（如"俏皮一点，句尾上扬"）；edge 引擎忽略，HTTP/克隆引擎会用'),
    httpEndpoint: schema.string().default('').volatile()
      .description('engine=http 时的 POST 地址，例如 http://127.0.0.1:8848/tts'),
    pythonPath: schema.string().default('').volatile()
      .description('带 edge-tts 的 Python 解释器；留空自动探测'),
    ffprobePath: schema.string().default('').volatile()
      .description('ffprobe 路径（精确音频时长）；留空自动探测'),
    ffmpegPath: schema.string().default('').volatile()
      .description('ffmpeg 路径（把 CosyVoice 的 wav 统一转成 mp3）；留空自动探测'),
    outDir: schema.string().default('').volatile()
      .description('默认音频输出目录；留空用 ~/Videos/dsh-voice'),
    previewText: schema.string().default(DEFAULT_SETTINGS.previewText).volatile()
      .description('voice_preview 的默认试听台词'),
    cosyvoiceUrl: schema.string().default(DEFAULT_SETTINGS.cosyvoiceUrl).volatile()
      .description('CosyVoice 服务地址（默认 http://127.0.0.1:8849/tts；也可填另一台机器）'),
    cosyvoiceMode: schema.union(['clone', 'sft', 'instruct', 'cross_lingual']).default('clone').volatile()
      .description('clone = 克隆参考音频；sft = 预训练音色；instruct = 指令控制；cross_lingual = 跨语种'),
    cosyvoiceSpeaker: schema.string().default('中文女').volatile()
      .description('sft 模式的说话人名，如「中文女」'),
    cosyvoiceRef: schema.string().default('').volatile()
      .description('克隆用的参考音频 id（voice_ref_list 可查）'),
    cosyvoiceInstruct: schema.string().default('').volatile()
      .description('instruct 模式的指令，如「用四川话说这句话」'),
    cosyvoiceRepo: schema.string().default('').volatile()
      .description('CosyVoice 仓库路径（含 cosyvoice 包），留空自动探测'),
    cosyvoicePython: schema.string().default('').volatile()
      .description('装了 CosyVoice 依赖的 Python；留空用插件 engine/venv'),
    cosyvoiceModelDir: schema.string().default('').volatile()
      .description('CosyVoice / 2 / 3 模型目录，如 D:/models/Fun-CosyVoice3-0.5B-2512'),
    cosyvoiceFp16: schema.boolean().default(true).volatile()
      .description('半精度推理（8G 显存建议开）'),
    // ── 唱歌（SVC）────────────────────────────────────────────────────────
    // 与 TTS 平行的第二条线：不参与 engine 选择，只有 voice_cover 工具用它。
    seedvcRepo: schema.string().default('').volatile()
      .description('Seed-VC 仓库路径（唱歌换嗓引擎）；留空自动探测常见位置'),
    seedvcPython: schema.string().default('').volatile()
      .description('跑 Seed-VC 的 Python（需装 torch / munch / einops / descript-audio-codec / demucs）；留空自动探测'),
    seedvcModel: schema.string().default('').volatile()
      .description('Seed-VC 的 DiT 权重路径；留空自动从 checkpoints 目录找'),
  })
  : undefined

export const Config = voiceSchema

/**
 * 读取 Config 字段：0.2.x 运行时把每个 volatile 字段包成带 `.get()` 的引用，
 * loader 提交 volatile 变更时就地改写引用，所以逐层解包后能读到最新值。
 * 普通对象（测试/无宿主）下原样返回。
 */
function readField(holder) {
  let current = holder
  for (let depth = 0; depth < 8; depth++) {
    if (current === undefined || current === null) return current
    if (typeof current.get !== 'function') return current
    current = current.get()
  }
  return current
}

function normalize(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const pick = (key, fallback) => {
    const value = readField(source[key])
    return value === undefined || value === null ? fallback : value
  }
  const ENGINE_IDS = new Set(['edge', 'cosyvoice', 'http'])
  const MODE_IDS = new Set(['clone', 'sft', 'instruct', 'cross_lingual'])
  return {
    enabled: pick('enabled', DEFAULT_SETTINGS.enabled) !== false,
    engine: ENGINE_IDS.has(pick('engine', DEFAULT_SETTINGS.engine)) ? pick('engine', DEFAULT_SETTINGS.engine) : 'edge',
    voice: String(pick('voice', DEFAULT_SETTINGS.voice) || DEFAULT_SETTINGS.voice),
    rate: Number(pick('rate', DEFAULT_SETTINGS.rate)) || 0,
    pitch: Number(pick('pitch', DEFAULT_SETTINGS.pitch)) || 0,
    volume: Number(pick('volume', DEFAULT_SETTINGS.volume)) || 0,
    styleHint: String(pick('styleHint', '') ?? ''),
    httpEndpoint: String(pick('httpEndpoint', '') ?? ''),
    pythonPath: String(pick('pythonPath', '') ?? ''),
    ffprobePath: String(pick('ffprobePath', '') ?? ''),
    ffmpegPath: String(pick('ffmpegPath', '') ?? ''),
    outDir: String(pick('outDir', '') ?? ''),
    previewText: String(pick('previewText', DEFAULT_SETTINGS.previewText) || DEFAULT_SETTINGS.previewText),
    cosyvoiceUrl: String(pick('cosyvoiceUrl', DEFAULT_SETTINGS.cosyvoiceUrl) || DEFAULT_SETTINGS.cosyvoiceUrl),
    cosyvoiceMode: MODE_IDS.has(pick('cosyvoiceMode', 'clone')) ? pick('cosyvoiceMode', 'clone') : 'clone',
    cosyvoiceSpeaker: String(pick('cosyvoiceSpeaker', DEFAULT_SETTINGS.cosyvoiceSpeaker) || DEFAULT_SETTINGS.cosyvoiceSpeaker),
    cosyvoiceRef: String(pick('cosyvoiceRef', '') ?? ''),
    cosyvoiceInstruct: String(pick('cosyvoiceInstruct', '') ?? ''),
    cosyvoiceRepo: String(pick('cosyvoiceRepo', '') ?? ''),
    cosyvoicePython: String(pick('cosyvoicePython', '') ?? ''),
    cosyvoiceModelDir: String(pick('cosyvoiceModelDir', '') ?? ''),
    cosyvoiceFp16: pick('cosyvoiceFp16', true) !== false,
    seedvcRepo: String(pick('seedvcRepo', '') ?? ''),
    seedvcPython: String(pick('seedvcPython', '') ?? ''),
    seedvcModel: String(pick('seedvcModel', '') ?? ''),
  }
}

/**
 * 插件自有配置文件。Config（设置页）是主路径，这份文件是兜底：
 *   - 宿主 settings.update 不可用 / 写入失败时，voice_set 仍能持久化；
 *   - 重启后即使设置页没有重新提交，音色也不会丢。
 * 位置：$DSH_HOME/voice/settings.json
 */
function configFilePath() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'voice', 'settings.json')
}

function loadStored() {
  try {
    const parsed = JSON.parse(readFileSync(configFilePath(), 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function saveStored(patch) {
  const file = configFilePath()
  const next = { ...loadStored(), ...patch }
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(next, null, 2), 'utf8')
  return next
}

/**
 * 插件入口。
 * @param ctx - 插件上下文。
 * @param config - 本行 Config（volatile 引用或普通对象）。
 */
export function apply(ctx, config) {
  // 读取优先级：设置页里非默认的值 > 插件配置文件 > 默认值。
  // schemastery 无法区分"用户显式设成默认"与"从未设置"，所以配置文件只在
  // Config 等于默认值时接管——这条启发式在"重启后保留上次音色"这个场景下成立。
  const read = () => {
    const base = normalize(config)
    const stored = loadStored()
    const merged = { ...base }
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (stored[key] !== undefined && merged[key] === DEFAULT_SETTINGS[key]) {
        merged[key] = stored[key]
      }
    }
    return merged
  }

  const write = async (patch) => {
    // 先落盘：即使下面的 settings 写入失败，用户的选择也不会丢。
    saveStored(patch)
    if (typeof ctx.settings?.update === 'function') {
      try {
        await ctx.settings.update(ENTRY_ID, patch)
      } catch (error) {
        ctx.logger?.warn?.(`[dsh-voice] 设置页写入失败（已落盘到 ${configFilePath()}）: ${error?.message ?? error}`)
      }
    }
    return read()
  }

  // ── 设置页数据通道（Typert Remote）───────────────────────────────────────
  // 浏览器侧不能直接读文件/调工具，音色配置与试听都走这个命名空间。
  // 注册失败不拦插件本身：工具仍可用，设置页会显示「Remote 未挂载」。
  try {
    new VideoVoiceRuntime(ctx, { read, write })
    ctx.effect(() => {
      const dispose = ctx.typert.register(VIDEO_VOICE_MANIFEST)
      return () => {
        void dispose()
      }
    }, 'dsh-voice: typert manifest')
  } catch (error) {
    ctx.logger?.warn?.(`[dsh-voice] Remote 注册失败（设置页将不可用）: ${error?.message ?? error}`)
  }

  // 本插件自带设置页（src/client.js），关闭自动生成的表单，避免出现两个配置入口。
  try {
    ctx.inject(['settings'], (child) => {
      child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
    })
  } catch (error) {
    ctx.logger?.warn?.(`[dsh-voice] 关闭自动表单失败（不影响自带设置页）: ${error?.message ?? error}`)
  }

  const disposers = []
  for (const tool of createTools(ctx, { read, write })) {
    try {
      const dispose = ctx.tools.register(tool)
      if (typeof dispose === 'function') disposers.push(dispose)
    } catch (error) {
      ctx.logger?.warn?.(`[dsh-voice] could not register ${tool.name}: ${error?.message ?? error}`)
    }
  }

  try {
    ctx.skills.register({
      name: VOICEOVER_SKILL_NAME,
      description: VOICEOVER_SKILL_DESCRIPTION,
      whenToUse: VOICEOVER_SKILL_WHEN_TO_USE,
      content: VOICEOVER_SKILL_CONTENT,
      source: 'runtime',
    })
  } catch (error) {
    ctx.logger?.warn?.(`[dsh-voice] skill 注册失败: ${error?.message ?? error}`)
  }

  ctx.logger?.info?.(
    `[dsh-voice] ready: voice=${read().voice} engine=${read().engine} entry=${ENTRY_ID}`,
  )

  const cleanup = () => {
    for (const dispose of disposers.reverse()) {
      try { dispose() } catch { /* already gone with the plugin scope */ }
    }
    disposers.length = 0
  }
  try { ctx.on('dispose', cleanup) } catch { /* older host without a dispose event */ }
  return cleanup
}