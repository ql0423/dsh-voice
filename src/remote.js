/**
 * 设置页的数据通道（Typert Remote）。
 *
 * 浏览器侧不能直接读文件、也不能调工具，所以音色配置、试听合成都要经这里：
 *   - getState：当前配置 + 音色表 + 预设 + 环境状态；
 *   - setConfig：写配置（落盘 + settings.update）；
 *   - preview：合成一句试听，把音频以 base64 回给浏览器播放。
 *
 * 形态对齐 dsh-cosplay（0.2.x / 0.3.0-rc.2 实测可用）：TypertRemoteService 子类 + 手写
 * Remote marker + manifest。参数 codec 主机侧用 src-json（strict 要求 create 工厂），
 * 结果一律 src-json。
 */
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

import { synthesize, engineStatus, defaultOutDir } from './engine.js'
import { VOICE_CATALOG, PRESETS, ENGINE_CATALOG, COSY_MODES, findVoice, DEFAULT_SETTINGS } from './presets.js'
import { listRefs, addRef, removeRef, refsDir, voiceHome } from './refs.js'
import { serviceHealth, startService, stopService } from './service.js'

/**
 * 手写应用 TC39 装饰器形态的 @Remote：marker 写到类原型上。
 *
 * 0.3 起（dsh-typert-protocol 0.3.0-rc.2）initializer 里用
 * `Object.getPrototypeOf(this)` 拿原型——假 context 的 addInitializer 必须
 * 以「原型是 proto」的对象当 this 调进去。0.2 那套 `fn.call({})` 在 0.3 会把
 * marker 打到 Object.prototype 上：remoteMethods() 读类原型时是空的（settings
 * 页靠 manifest 还能通，但 Remote 标记等于丢了）。
 */
function markRemoteMethod(proto, methodName) {
  const context = {
    kind: 'method',
    name: methodName,
    static: false,
    private: false,
    addInitializer(fn) {
      fn.call(Object.create(proto))
    },
  }
  try {
    Remote(proto[methodName], context)
  } catch (error) {
    console.warn(`[dsh-voice] Remote marker 失败（${methodName}）: ${error?.message ?? error}`)
  }
}

const MAX_PREVIEW_BYTES = 3 * 1024 * 1024

export class VideoVoiceRuntime extends TypertRemoteService {
  /**
   * @param ctx - 插件上下文。
   * @param deps - { read, write } 由 index.js 提供。
   */
  constructor(ctx, deps) {
    super(ctx, 'videoVoice')
    this._read = deps.read
    this._write = deps.write
  }

  async getState() {
    const config = this._read()
    const env = engineStatus(config)
    return {
      config,
      defaults: DEFAULT_SETTINGS,
      voices: VOICE_CATALOG,
      presets: PRESETS,
      engines: ENGINE_CATALOG,
      modes: COSY_MODES,
      refs: listRefs().map(item => ({ id: item.id, name: item.name, promptText: item.promptText, size: item.size })),
      refsDir: refsDir(),
      service: await serviceHealth(config),
      environment: {
        python: env.python || '',
        ffprobe: env.ffprobe || '',
        ffmpeg: env.ffmpeg || '',
        outDir: defaultOutDir(config),
      },
    }
  }

  async setConfig(patch) {
    const safe = patch && typeof patch === 'object' ? patch : {}
    await this._write(safe)
    return this.getState()
  }

  /** 参考音频库：list / add（路径）/ upload（base64）/ remove。 */
  async refs(args) {
    const input = args && typeof args === 'object' ? args : {}
    const action = String(input.action || 'list')
    let message = ''
    if (action === 'add') {
      const record = addRef(input.path, { name: input.name, promptText: input.promptText })
      message = `已导入「${record.name}」`
    } else if (action === 'upload') {
      const raw = String(input.base64 || '')
      if (!raw) throw new Error('没有收到音频数据')
      const extension = path.extname(String(input.fileName || 'ref.wav')).toLowerCase() || '.wav'
      const tmpDir = path.join(voiceHome(), 'tmp')
      mkdirSync(tmpDir, { recursive: true })
      const tmpFile = path.join(tmpDir, `upload-${Date.now()}${extension}`)
      writeFileSync(tmpFile, Buffer.from(raw, 'base64'))
      const record = addRef(tmpFile, { name: input.name, promptText: input.promptText })
      message = `已导入「${record.name}」`
    } else if (action === 'remove') {
      const record = removeRef(String(input.id || ''))
      message = record ? `已删除「${record.name}」` : '没有这个参考音频'
    }
    return {
      message,
      refs: listRefs().map(item => ({ id: item.id, name: item.name, promptText: item.promptText, size: item.size })),
    }
  }

  /** 服务生命周期：status / start / stop。 */
  async service(args) {
    const input = args && typeof args === 'object' ? args : {}
    const action = String(input.action || 'status')
    const config = this._read()
    let message = ''
    if (action === 'start') {
      const result = await startService(config, { timeoutMs: input.timeoutMs })
      message = result.ok ? '服务已就绪' : (result.problems || ['启动失败']).join('；')
    } else if (action === 'stop') {
      message = stopService().message
    }
    return { message, health: await serviceHealth(config) }
  }

  /**
   * 合成一句试听。返回 base64，让浏览器用 <audio> 放——比主机外放更可控，
   * 也不会在远程访问时"声音留在服务器上"。
   */
  async preview(args) {
    const input = args && typeof args === 'object' ? args : {}
    const config = this._read()
    const text = String(input.text || config.previewText || '这是本鱼的试音。').slice(0, 300)
    const result = await synthesize(config, {
      texts: [text],
      voice: input.voice || config.voice,
      rate: input.rate ?? config.rate,
      pitch: input.pitch ?? config.pitch,
      engine: input.engine,
      cosyvoiceMode: input.cosyvoiceMode,
      cosyvoiceRef: input.cosyvoiceRef,
      cosyvoiceInstruct: input.cosyvoiceInstruct,
      outDir: `${defaultOutDir(config)}/_preview`,
      prefix: 'preview',
    })
    const file = result.files[0]
    const bytes = readFileSync(file.path)
    if (bytes.length > MAX_PREVIEW_BYTES) {
      throw new Error('试听音频过大，请缩短试听文本')
    }
    const voice = findVoice(result.voice)
    return {
      audio: bytes.toString('base64'),
      mime: file.path.toLowerCase().endsWith('.wav') ? 'audio/wav' : 'audio/mpeg',
      seconds: file.seconds,
      engine: result.engine,
      voice: result.voice,
      voiceName: voice?.name ?? '',
      text,
      path: file.path,
    }
  }
}

for (const method of ['getState', 'setConfig', 'refs', 'service', 'preview']) {
  markRemoteMethod(VideoVoiceRuntime.prototype, method)
}

const srcJsonCodec = typeSymbol => ({ mode: 'src-json', typeSymbol })

export const VIDEO_VOICE_INVOCATIONS = [
  {
    id: 'dsh-voice#videoVoice/getState',
    service: 'videoVoice',
    namespace: 'videoVoice',
    method: 'getState',
    invocation: { kind: 'direct' },
    parameters: [],
    result: srcJsonCodec('dsh-voice#VideoVoiceState'),
  },
  {
    id: 'dsh-voice#videoVoice/setConfig',
    service: 'videoVoice',
    namespace: 'videoVoice',
    method: 'setConfig',
    invocation: { kind: 'direct' },
    parameters: [{ name: 'patch', wire: 'patch', source: 'json', codec: srcJsonCodec('dsh-voice#VideoVoicePatch') }],
    result: srcJsonCodec('dsh-voice#VideoVoiceState'),
  },
  {
    id: 'dsh-voice#videoVoice/refs',
    service: 'videoVoice',
    namespace: 'videoVoice',
    method: 'refs',
    invocation: { kind: 'direct' },
    parameters: [{ name: 'args', wire: 'args', source: 'json', codec: srcJsonCodec('dsh-voice#VideoVoiceRefsArgs') }],
    result: srcJsonCodec('dsh-voice#VideoVoiceRefs'),
  },
  {
    id: 'dsh-voice#videoVoice/service',
    service: 'videoVoice',
    namespace: 'videoVoice',
    method: 'service',
    invocation: { kind: 'direct' },
    parameters: [{ name: 'args', wire: 'args', source: 'json', codec: srcJsonCodec('dsh-voice#VideoVoiceServiceArgs') }],
    result: srcJsonCodec('dsh-voice#VideoVoiceServiceResult'),
  },
  {
    id: 'dsh-voice#videoVoice/preview',
    service: 'videoVoice',
    namespace: 'videoVoice',
    method: 'preview',
    invocation: { kind: 'direct' },
    parameters: [{ name: 'args', wire: 'args', source: 'json', codec: srcJsonCodec('dsh-voice#VideoVoicePreviewArgs') }],
    result: srcJsonCodec('dsh-voice#VideoVoicePreview'),
  },
]

const VIDEO_VOICE_MEMBERS = [
  { kind: 'method', name: 'getState', signature: 'getState(): Promise<VideoVoiceState>' },
  { kind: 'method', name: 'setConfig', signature: 'setConfig(patch: VideoVoicePatch): Promise<VideoVoiceState>' },
  { kind: 'method', name: 'refs', signature: 'refs(args: VideoVoiceRefsArgs): Promise<VideoVoiceRefs>' },
  { kind: 'method', name: 'service', signature: 'service(args: VideoVoiceServiceArgs): Promise<VideoVoiceServiceResult>' },
  { kind: 'method', name: 'preview', signature: 'preview(args: VideoVoicePreviewArgs): Promise<VideoVoicePreview>' },
]

export const VIDEO_VOICE_MANIFEST = {
  package: 'dsh-voice',
  face: 'host',
  schemas: [],
  model: {
    services: [
      {
        key: 'videoVoice',
        exportName: 'VideoVoiceRuntime',
        description: '视频旁白音色配置（dsh-voice 设置页数据通道）。',
        tags: [],
        members: VIDEO_VOICE_MEMBERS,
      },
    ],
    events: [],
    objects: [],
  },
  invocations: VIDEO_VOICE_INVOCATIONS,
}