/**
 * 合成引擎适配层（主机侧）。
 *
 * 职责边界：
 *   - 找 Python（edge-tts 装在哪个解释器里）；
 *   - 把任务塞给 scripts/tts.py，回收 JSON；
 *   - 找 ffprobe（精确时长）、试听时把音频放出来。
 *
 * 真正的重采样/合成都在 Python 里，本文件只管"进程、路径、错误翻译"。
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { findRef, refFilePath } from './refs.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const TTS_SCRIPT = path.resolve(HERE, '..', 'scripts', 'tts.py')

const PY_CANDIDATES = [
  'python',
  'py',
  'python3',
  'E:\\Python312\\python.exe',
  'C:\\Python312\\python.exe',
]

let pythonCache = { key: null, value: null }

/** 找 ffprobe：配置优先，其次环境变量，其次 PATH / 常见安装位。 */
export function resolveFfprobe(config = {}) {
  const candidates = [
    config.ffprobePath,
    process.env.DSH_VOICE_FFPROBE,
    'D:\\ACLOS\\Cross\\recorder-release\\ffprobe.exe',
    'ffprobe',
  ].filter(Boolean)
  for (const candidate of candidates) {
    try {
      const result = spawnSync(candidate, ['-version'], { windowsHide: true, timeout: 5000, stdio: 'ignore' })
      if (result.status === 0) return candidate
    } catch { /* try the next one */ }
  }
  return ''
}

/**
 * 找能 `import edge_tts` 的 Python。
 * 结果按"用户配置的解释器"缓存：换了 pythonPath 会重新探测。
 */
export function resolvePython(config = {}) {
  const key = config.pythonPath || ''
  if (pythonCache.key === key && pythonCache.value) return pythonCache.value

  const candidates = [
    config.pythonPath,
    process.env.DSH_VOICE_PYTHON,
    ...PY_CANDIDATES,
  ].filter(Boolean)

  const seen = new Set()
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue
    seen.add(candidate)
    const probe = spawnSync(candidate, ['-c', 'import edge_tts'], {
      windowsHide: true, timeout: 15000, encoding: 'utf8',
    })
    if (probe.status === 0) {
      pythonCache = { key, value: candidate }
      return candidate
    }
  }
  return null
}

/** 找 ffmpeg：CosyVoice 吐 wav，视频管线要 mp3，靠它统一格式。 */
export function resolveFfmpeg(config = {}) {
  const candidates = [
    config.ffmpegPath,
    process.env.DSH_VOICE_FFMPEG,
    'D:\\ACLOS\\Cross\\recorder-release\\ffmpeg.exe',
    'ffmpeg',
  ].filter(Boolean)
  for (const candidate of candidates) {
    try {
      const result = spawnSync(candidate, ['-version'], { windowsHide: true, timeout: 5000, stdio: 'ignore' })
      if (result.status === 0) return candidate
    } catch { /* try the next one */ }
  }
  return ''
}

export function cosyVoiceLabel(config = {}, task = {}) {
  const mode = String(task.cosyvoiceMode || config.cosyvoiceMode || 'clone').toLowerCase()
  if (mode === 'sft') {
    return `CosyVoice · 预训练音色 · ${task.cosyvoiceSpeaker || config.cosyvoiceSpeaker || '中文女'}`
  }
  if (mode === 'instruct') {
    const instruct = String(task.cosyvoiceInstruct || config.cosyvoiceInstruct || '').trim()
    return `CosyVoice · 指令 · ${instruct || '（未填指令）'}`
  }
  const refId = String(task.cosyvoiceRef || config.cosyvoiceRef || '')
  const ref = refId ? findRef(refId) : null
  return `CosyVoice · ${mode} · ${ref?.name || refId || '未选参考音频'}`
}

/**
 * 组 CosyVoice 的推理参数。
 * mode 与参考音频的约束在这里一次说清，免得跑到模型里才报一句看不懂的错。
 */
export function buildCosyVoiceOptions(config = {}, task = {}) {
  const mode = String(task.cosyvoiceMode || config.cosyvoiceMode || 'clone').toLowerCase()
  const refId = String(task.cosyvoiceRef || config.cosyvoiceRef || '')
  const ref = refId ? findRef(refId) : null
  const options = {
    mode,
    speaker: String(task.cosyvoiceSpeaker || config.cosyvoiceSpeaker || ''),
    instruct: String(task.cosyvoiceInstruct || config.cosyvoiceInstruct || ''),
    speed: 1 + (Number(task.rate ?? config.rate) || 0) / 100,
  }
  if (mode === 'sft') {
    if (!options.speaker) {
      throw new Error('CosyVoice 的「预训练音色」模式需要选一个说话人；用 voice_service status 看可用列表')
    }
    return options
  }
  if (!ref) {
    throw new Error(
      'CosyVoice 的克隆 / 指令模式需要参考音频：先在设置页「音色」里导入一段 5–15 秒的人声，' +
      '并填上它逐字对应的文本（promptText）',
    )
  }
  options.prompt_wav = refFilePath(ref)
  options.prompt_text = ref.promptText
  if (mode === 'instruct' && !options.instruct) {
    throw new Error('指令模式需要一句指令，例如「用四川话说这句话」「语气兴奋一点」')
  }
  return options
}

/** 是否具备 edge 引擎的运行条件（只做轻量判断，不触发网络）。 */
export function engineStatus(config = {}) {
  const python = resolvePython(config)
  return {
    python,
    ffprobe: resolveFfprobe(config),
    ffmpeg: resolveFfmpeg(config),
    script: TTS_SCRIPT,
    scriptExists: existsSync(TTS_SCRIPT),
  }
}

/** 默认输出目录：~/Videos/dsh-voice。 */
export function defaultOutDir(config = {}) {
  const configured = config.outDir
  const target = configured
    ? path.resolve(configured)
    : path.join(os.homedir(), 'Videos', 'dsh-voice')
  try { mkdirSync(target, { recursive: true }) } catch { /* report at call time */ }
  return target
}

/**
 * 调 Python 合成。
 * @param config - 插件配置（pythonPath / ffprobePath / httpEndpoint）。
 * @param task - { texts, voice, rate, pitch, volume, outDir, prefix, engine }。
 * @returns Promise<{ files, total, outDir, engine, voice }>，失败抛错。
 */
export function synthesize(config, task) {
  const python = resolvePython(config)
  if (!python) {
    throw new Error(
      '找不到带 edge-tts 的 Python。装一下：pip install edge-tts；' +
      '或在设置页「视频配音」把 pythonPath 指到有 edge_tts 的解释器（如 E:\\Python312\\python.exe）。',
    )
  }
  if (!existsSync(TTS_SCRIPT)) {
    throw new Error(`合成脚本缺失: ${TTS_SCRIPT}（插件安装不完整）`)
  }

  const engine = task.engine || config.engine || 'edge'
  const outDir = defaultOutDir({ ...config, outDir: task.outDir || config.outDir })
  const endpoint = engine === 'cosyvoice'
    ? (config.cosyvoiceUrl || 'http://127.0.0.1:8849/tts')
    : (engine === 'http' ? (config.httpEndpoint || '') : '')

  const job = {
    engine,
    texts: task.texts,
    // edge 的 voice 是 zh-CN-xxx 音色 id；CosyVoice 没有这个概念，
    // 写进 timing.json 的应该是"哪个模式 + 哪段参考音频"，否则报告里会出现
    // 一个根本没参与合成的 edge 音色名。
    voice: engine === 'cosyvoice' ? cosyVoiceLabel(config, task) : (task.voice || config.voice),
    rate: task.rate ?? config.rate,
    pitch: task.pitch ?? config.pitch,
    volume: task.volume ?? config.volume,
    outDir,
    prefix: task.prefix || 'line',
    ffprobe: resolveFfprobe(config),
    ffmpeg: resolveFfmpeg(config),
    endpoint,
    styleHint: task.styleHint ?? config.styleHint ?? '',
  }

  if (engine === 'cosyvoice') {
    job.cosyvoice = buildCosyVoiceOptions(config, task)
  }

  const timeout = Math.min(600000, 60000 + job.texts.length * 20000)

  return new Promise((resolve, reject) => {
    const child = spawn(python, [TTS_SCRIPT], {
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { child.kill() } catch { /* already gone */ }
      reject(new Error(`合成超时（${Math.round(timeout / 1000)}s）：${job.texts.length} 行文本`))
    }, timeout)

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', error => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error(`启动 Python 失败: ${error.message}`))
    })
    child.on('close', code => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      let payload = null
      try { payload = JSON.parse(stdout.trim()) } catch { /* keep raw */ }
      if (payload && payload.ok) return resolve(payload)
      const detail = payload?.error
        || stderr.trim().split('\n').slice(-6).join('\n')
        || stdout.trim().slice(-800)
        || `退出码 ${code}`
      reject(new Error(detail))
    })

    child.stdin.write(JSON.stringify(job))
    child.stdin.end()
  })
}

/** 用系统播放器放一段音频（试听）；失败不致命。 */
export function playAudio(filePath, seconds = 0) {
  if (!existsSync(filePath)) throw new Error(`音频不存在: ${filePath}`)
  const escaped = filePath.replace(/'/g, "''")
  const wait = Math.max(800, Math.round((seconds || 4) * 1000) + 600)
  const script = [
    'Add-Type -AssemblyName PresentationCore',
    '$player = New-Object System.Windows.Media.MediaPlayer',
    '$player.Volume = 0.9',
    `$player.Open([uri]::new((Resolve-Path -LiteralPath '${escaped}').Path))`,
    '$player.Play()',
    `Start-Sleep -Milliseconds ${wait}`,
    '$player.Close()',
  ].join('; ')
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', script], {
    windowsHide: true, timeout: wait + 15000, encoding: 'utf8',
  })
  if (result.error) throw new Error(`播放失败: ${result.error.message}`)
  if (result.status !== 0) {
    throw new Error(`播放失败: ${(result.stderr || '').trim().slice(-300) || `退出码 ${result.status}`}`)
  }
  return true
}