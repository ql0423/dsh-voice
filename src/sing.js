/**
 * 唱歌（SVC）—— 与 TTS 平行的第二条线。
 *
 * 为什么单独一个模块：
 *   TTS 是「文本 → 声音」，模型自己决定节奏和音高；SVC 是「声音 → 声音」，
 *   旋律和节奏来自源音频，只把音色换掉。两者输入不是同一类东西，
 *   硬塞进 engine 会把抽象弄脏，所以这里独立成 voice_cover 工具。
 *
 * 依赖的是外部引擎（Seed-VC + demucs），本插件不打包它们的代码：
 *   Seed-VC 是 GPL-3.0，打包进来整个插件都得跟着 GPL。
 *   所以只调用用户自己装好的仓库与解释器，路径可配。
 *
 * 流程：分离人声 → 换嗓 → 与伴奏混合 → 出片。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { resolveFfmpeg } from './engine.js'
import { findRef, refFilePath } from './refs.js'

/** demucs 输出在 <outDir>/htdemucs/<曲名>/{vocals,no_vocals}.wav */
function demucsPath(outDir, songName, stem) {
  return path.join(outDir, 'htdemucs', songName, `${stem}.wav`)
}

function songBaseName(file) {
  return path.basename(file, path.extname(file))
}

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', ...(options.env || {}) },
    })
    let stdout = ''
    let stderr = ''
    const timeout = setTimeout(() => {
      try { child.kill() } catch { /* gone */ }
      reject(new Error(`${options.label || command} 超时（${Math.round((options.timeoutMs || 600000) / 1000)}s）`))
    }, options.timeoutMs || 600000)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', error => {
      clearTimeout(timeout)
      reject(new Error(`${options.label || command} 启动失败：${error.message}`))
    })
    child.on('close', code => {
      clearTimeout(timeout)
      if (code === 0) return resolve({ stdout, stderr })
      const tail = (stderr || stdout).trim().split('\n').slice(-6).join('\n')
      reject(new Error(`${options.label || command} 退出码 ${code}\n${tail}`))
    })
  })
}

function probeDuration(file, ffprobe) {
  if (!ffprobe) return 0
  return new Promise(resolve => {
    const child = spawn(ffprobe, ['-v', 'error', '-show_entries', 'format=duration',
      '-of', 'default=nw=1:nk=1', file], { windowsHide: true })
    let out = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.on('close', () => resolve(Number(out.trim()) || 0))
    child.on('error', () => resolve(0))
  })
}

/** 找 Seed-VC 仓库：显式配置 > 常见位置。 */
export function resolveSeedVc(config = {}) {
  const candidates = []
  if (config.seedvcRepo) candidates.push(config.seedvcRepo)
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  candidates.push(
    path.join(home, 'voice', 'Seed-VC'),
    path.join(os.homedir(), 'Seed-VC'),
    'E:/DeepSeek Harness/Seed-VC',
  )
  for (const dir of candidates) {
    if (dir && existsSync(path.join(dir, 'inference.py'))) return dir
  }
  return ''
}

/** 跑 Seed-VC 的 Python：显式配置 > 插件 engine/venv > 仓库 .venv > CosyVoice 的 python。
 *
 * engine/venv 排第二是有原因的：本插件装 CosyVoice 时已经把 torch + 一堆依赖装进去了，
 * 实测能直接跑 Seed-VC；而 Seed-VC 自己的 .venv 常常是装到一半的空壳，
 * 先试它反而会撞上「No module named torch」。
 */
export function resolveSeedVcPython(config = {}, repo = '') {
  const candidates = []
  if (config.seedvcPython) candidates.push(config.seedvcPython)
  candidates.push('E:/DeepSeek Harness/dsh-voice/engine/venv/Scripts/python.exe')
  if (config.cosyvoicePython) candidates.push(config.cosyvoicePython)
  if (repo) candidates.push(path.join(repo, '.venv', 'Scripts', 'python.exe'), path.join(repo, '.venv', 'bin', 'python'))
  for (const file of candidates) {
    if (file && existsSync(file)) return file
  }
  return 'python'
}

/** 找 DiT checkpoint：配置 > checkpoints 缓存里最大的 .pth。 */
export function resolveSeedVcCheckpoint(config = {}, repo = '') {
  if (config.seedvcModel) return config.seedvcModel
  const root = repo ? path.join(repo, 'checkpoints') : ''
  if (!root || !existsSync(root)) return ''
  let best = ''
  let bestSize = 0
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) { walk(full); continue }
      if (!entry.name.endsWith('.pth')) continue
      const size = statSync(full).size
      if (size > bestSize) { bestSize = size; best = full }
    }
  }
  try { walk(root) } catch { return '' }
  return best
}

export function singStatus(config = {}) {
  const repo = resolveSeedVc(config)
  const python = resolveSeedVcPython(config, repo)
  const checkpoint = resolveSeedVcCheckpoint(config, repo)
  const ffmpeg = resolveFfmpeg(config)
  return {
    repo,
    python,
    checkpoint,
    ffmpeg,
    ready: Boolean(repo && checkpoint),
    note: !repo
      ? '没有 Seed-VC 仓库：git clone https://github.com/Plachtaa/Seed-VC，或用 CNB 镜像'
      : (!checkpoint ? 'Seed-VC 仓库在，但还没有 DiT 权重（首次推理会自动下载）' : ''),
  }
}

/**
 * 唱歌：源音频（歌）→ 分离人声 → 换成参考音色 → 与伴奏混合。
 *
 * @param {{ song: string, ref?: string, outDir: string, prefix?: string,
 *           semitones?: number, steps?: number, noSep?: boolean }} task
 */
export async function singCover(config, task) {
  if (!task.song || !existsSync(task.song)) {
    throw new Error(`找不到要唱的歌：${task.song || '(空)'}`)
  }
  const status = singStatus(config)
  if (!status.repo) throw new Error(status.note)

  const ffmpeg = status.ffmpeg
  if (!ffmpeg) throw new Error('没找到 ffmpeg：请设置 ffmpegPath，或把它加入 PATH')

  const refId = task.ref || config.cosyvoiceRef
  const ref = refId ? findRef(refId) : null
  if (!ref) {
    throw new Error('唱歌需要一段参考音频：先用 voice_ref_add 导入，再传 ref（或用 cosyvoiceRef）')
  }
  const refPath = refFilePath(ref)
  if (!existsSync(refPath)) throw new Error(`参考音频文件不见了：${refPath}`)

  const outDir = task.outDir
  mkdirSync(outDir, { recursive: true })
  const base = songBaseName(task.song)
  const workDir = path.join(outDir, `_work_${base}`)
  mkdirSync(workDir, { recursive: true })
  const steps = Math.max(4, Math.min(100, Number(task.steps) || 30))
  const semitones = Number(task.semitones) || 0

  let vocalFile
  let instFile = ''

  if (task.noSep) {
    // 用户已经分好了人声，直接用
    vocalFile = task.song
  } else {
    await run(status.python, ['-m', 'demucs', '--two-stems=vocals', '-d', 'cuda',
      '-o', workDir, task.song], {
      label: '分离人声（demucs）',
      timeoutMs: 900000,
    })
    const songName = songBaseName(task.song)
    vocalFile = demucsPath(workDir, songName, 'vocals')
    instFile = demucsPath(workDir, songName, 'no_vocals')
    if (!existsSync(vocalFile)) throw new Error(`demucs 没有产出人声：${vocalFile}`)
  }

  const vcOut = path.join(workDir, 'vc')
  mkdirSync(vcOut, { recursive: true })
  await run(status.python, ['-u', 'inference.py',
    '--source', vocalFile,
    '--target', refPath,
    '--output', vcOut,
    '--diffusion-steps', String(steps),
    '--f0-condition', 'True',
    '--semi-tone-shift', String(semitones),
  ], {
    cwd: status.repo,
    label: '换嗓（Seed-VC）',
    timeoutMs: 1800000,
    env: { HF_ENDPOINT: process.env.HF_ENDPOINT || 'https://hf-mirror.com' },
  })

  const converted = readdirSync(vcOut).filter(name => name.endsWith('.wav')).sort()
  if (!converted.length) throw new Error('Seed-VC 没有产出音频，看日志确认是不是显存不够')
  const convertedPath = path.join(vcOut, converted[converted.length - 1])

  const prefix = (task.prefix || base).replace(/[\\/:*?"<>|]/g, '_')
  const target = path.join(outDir, `${prefix}_cover.mp3`)

  if (instFile && existsSync(instFile)) {
    await run(ffmpeg, ['-v', 'error', '-y',
      '-i', convertedPath, '-i', instFile,
      '-filter_complex',
      '[0:a]aresample=44100,aformat=channel_layouts=stereo,volume=4dB[v];' +
      '[1:a]aresample=44100,aformat=channel_layouts=stereo,volume=-3dB[b];' +
      '[v][b]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[out]',
      '-map', '[out]', '-c:a', 'libmp3lame', '-b:a', '192k', target,
    ], { label: '混伴奏', timeoutMs: 300000 })
  } else {
    await run(ffmpeg, ['-v', 'error', '-y', '-i', convertedPath,
      '-c:a', 'libmp3lame', '-b:a', '192k', target], { label: '导出 mp3', timeoutMs: 300000 })
  }

  const seconds = await probeDuration(target, config.ffprobePath || 'ffprobe')
  return {
    ok: true,
    file: target,
    seconds,
    ref: ref.name,
    repo: status.repo,
    steps,
    semitones,
    separated: !task.noSep,
    workDir,
  }
}
