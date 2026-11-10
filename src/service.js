/**
 * CosyVoice 本地服务的生命周期管理。
 *
 * 模型加载一次要十几秒到几十秒，所以不跟着每次合成重启：插件负责把
 * `scripts/cosyvoice_bridge.py` 以常驻子进程拉起来，之后所有合成走 HTTP。
 *
 * 状态落在 $DSH_HOME/voice/service.json（pid + 端口），日志写到同目录 cosyvoice.log，
 * 这样用户出问题时有东西可看，而不是只看到一句"合成失败"。
 */
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { spawn } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BRIDGE_SCRIPT = path.resolve(HERE, '..', 'scripts', 'cosyvoice_bridge.py')
// 官方 AutoModel 认这三个文件；目录里至少得有一个，否则模型根本没下全。
const MODEL_CONFIG_FILES = ['cosyvoice3.yaml', 'cosyvoice2.yaml', 'cosyvoice.yaml']

function voiceHome() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'voice')
}

function stateFile() {
  return path.join(voiceHome(), 'service.json')
}

function logFile() {
  return path.join(voiceHome(), 'cosyvoice.log')
}

/** 从 http://127.0.0.1:8849/tts 推出 http://127.0.0.1:8849 与端口。 */
export function parseService(config = {}) {
  const raw = String(config.cosyvoiceUrl || 'http://127.0.0.1:8849/tts').trim()
  try {
    const url = new URL(raw)
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
    return {
      base: `${url.protocol}//${url.host}`,
      tts: raw,
      port,
      host: url.hostname,
      remote: !['127.0.0.1', 'localhost', '::1'].includes(url.hostname),
    }
  } catch {
    return { base: 'http://127.0.0.1:8849', tts: raw, port: 8849, host: '127.0.0.1', remote: false }
  }
}

async function getJson(url, timeoutMs = 3000) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}

function readState() {
  try {
    return JSON.parse(readFileSync(stateFile(), 'utf8'))
  } catch {
    return null
  }
}

function writeState(state) {
  mkdirSync(voiceHome(), { recursive: true })
  writeFileSync(stateFile(), JSON.stringify(state, null, 2), 'utf8')
}

/** 探测服务是否活着；返回 { running, ready, model, speakers, error }。 */
export async function serviceHealth(config = {}) {
  const service = parseService(config)
  try {
    const health = await getJson(`${service.base}/health`, 2500)
    return {
      running: true,
      ready: Boolean(health?.ready),
      model: health?.model ?? '',
      sampleRate: health?.sample_rate ?? 24000,
      speakers: Array.isArray(health?.speakers) ? health.speakers : [],
      base: service.base,
      log: logFile(),
    }
  } catch (error) {
    const state = readState()
    return {
      running: false,
      ready: false,
      model: '',
      speakers: [],
      base: service.base,
      error: String(error?.message ?? error),
      pid: state?.pid ?? null,
      log: logFile(),
    }
  }
}

function resolvePython(config = {}) {
  const candidates = [
    config.cosyvoicePython,
    process.env.DSH_VOICE_COSY_PYTHON,
    path.join(voiceHome(), '..', 'engine', 'venv', 'Scripts', 'python.exe'),
    'python',
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (candidate === 'python' || existsSync(candidate)) return candidate
  }
  return null
}

function resolveRepo(config = {}) {
  const candidates = [
    config.cosyvoiceRepo,
    process.env.DSH_VOICE_COSY_REPO,
    path.join(os.homedir(), 'CosyVoice'),
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (existsSync(path.join(candidate, 'cosyvoice'))) return candidate
  }
  return null
}

/** 启动前的静态检查，返回缺失项，让调用方一次把话说完。 */
export function preflight(config = {}) {
  const problems = []
  const python = resolvePython(config)
  if (!python || (python !== 'python' && !existsSync(python))) {
    problems.push('找不到 CosyVoice 的 Python 环境（设置 cosyvoicePython，或在插件 engine/venv 下建好虚拟环境）')
  }
  if (!existsSync(BRIDGE_SCRIPT)) problems.push(`桥接脚本缺失: ${BRIDGE_SCRIPT}`)
  const repo = resolveRepo(config)
  if (!repo) problems.push('找不到 CosyVoice 仓库（设置 cosyvoiceRepo，例如 E:/.../engine/CosyVoice）')
  const modelDir = String(config.cosyvoiceModelDir || '').trim()
  if (!modelDir) problems.push('没有设置模型目录（cosyvoiceModelDir，例如 D:/models/Fun-CosyVoice3-0.5B-2512）')
  else if (!existsSync(modelDir)) problems.push(`模型目录不存在: ${modelDir}`)
  else if (!MODEL_CONFIG_FILES.some((name) => existsSync(path.join(modelDir, name)))) {
    // 目录在但配置不在：多半是模型下了一半，这时候让 uvicorn 起来只会报 yaml not found
    problems.push(`模型目录里没有 ${MODEL_CONFIG_FILES.join(' / ')}，模型可能没下完: ${modelDir}`)
  }
  return { ok: problems.length === 0, problems, python, repo, modelDir, bridge: BRIDGE_SCRIPT }
}

/**
 * 拉起常驻服务并等它就绪。
 * @returns {Promise<{ok, health, log, message}>}
 */
export async function startService(config = {}, options = {}) {
  const service = parseService(config)
  const existing = await serviceHealth(config)
  if (existing.running && existing.ready) {
    return { ok: true, already: true, health: existing }
  }

  const check = preflight(config)
  if (!check.ok) {
    return { ok: false, problems: check.problems, health: existing }
  }
  if (service.remote) {
    return { ok: false, problems: [`服务地址是远端（${service.base}），本机不负责启动；请在那台机器上运行 cosyvoice_bridge.py`], health: existing }
  }

  mkdirSync(voiceHome(), { recursive: true })
  const log = openSync(logFile(), 'a')
  const args = ['-u', BRIDGE_SCRIPT, '--model-dir', check.modelDir, '--repo', check.repo, '--port', String(service.port), '--host', '127.0.0.1']
  if (config.cosyvoiceFp16) args.push('--fp16')

  const child = spawn(check.python, args, {
    cwd: check.repo,
    detached: true,
    stdio: ['ignore', log, log],
    windowsHide: true,
    env: {
      ...process.env,
      // 仓库根负责 import cosyvoice.*，Matcha-TTS 负责 flow matching 依赖；
      // 少一个都会在加载模型时 ModuleNotFoundError。
      PYTHONPATH: [check.repo, path.join(check.repo, 'third_party', 'Matcha-TTS')].join(path.delimiter),
      PYTHONIOENCODING: 'utf-8',
      PYTHONUTF8: '1',
    },
  })
  child.unref()
  closeSync(log)
  writeState({ pid: child.pid, port: service.port, startedAt: new Date().toISOString(), modelDir: check.modelDir })

  const timeoutMs = Math.max(30000, Number(options.timeoutMs) || 180000)
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 3000))
    const health = await serviceHealth(config)
    if (health.running && health.ready) {
      return { ok: true, started: true, health, log: logFile() }
    }
  }
  return {
    ok: false,
    problems: [`服务在 ${Math.round(timeoutMs / 1000)} 秒内没有就绪，看日志: ${logFile()}`],
    health: await serviceHealth(config),
  }
}

/** 停止本机拉起的服务（按 pid 文件）。 */
export function stopService() {
  const state = readState()
  if (!state?.pid) return { ok: true, message: '没有本插件启动过的服务' }
  try {
    process.kill(state.pid)
  } catch (error) {
    try { unlinkSync(stateFile()) } catch { /* ignore */ }
    return { ok: true, message: `进程 ${state.pid} 已不在（${error.code || error.message}）` }
  }
  try { unlinkSync(stateFile()) } catch { /* ignore */ }
  return { ok: true, message: `已停止进程 ${state.pid}` }
}

/** 给状态展示用的一段文字。 */
export function describeHealth(health) {
  if (!health) return '未知'
  if (health.running && health.ready) return `运行中（${health.model || 'CosyVoice'}，音色 ${health.speakers?.length ?? 0} 个）`
  if (health.running) return '服务在，但模型未就绪'
  return `未运行${health.error ? `（${health.error}）` : ''}`
}