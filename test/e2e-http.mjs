/**
 * 端到端测试：不依赖真实模型，验证"HTTP 引擎 → wav → ffmpeg 转 mp3 → 时长"整条链路。
 *
 * 起一个本地假 TTS 服务（返回固定 wav），把 tts.py 当黑盒跑，断言：
 *   - 输出确实是 .mp3（CosyVoice 走的就是这条路）；
 *   - 时长来自 ffprobe，不是估算；
 *   - 多行各自成文件。
 *
 * 用法：node test/e2e-http.mjs
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const TTS = path.join(ROOT, 'scripts', 'tts.py')

/** 优先环境变量，其次 PATH；别硬编码某台机器的安装路径。 */
function findBinary(name) {
  const fromEnv = process.env[`${name.toUpperCase()}_PATH`] || process.env[name.toUpperCase()]
  if (fromEnv && existsSync(fromEnv)) return fromEnv
  const probe = spawnSync(process.platform === 'win32' ? 'where' : 'which', [name], { encoding: 'utf8' })
  const first = (probe.stdout || '').split(/\r?\n/).map(line => line.trim()).find(Boolean)
  return first && existsSync(first) ? first : ''
}

const FFMPEG = findBinary('ffmpeg')
const FFPROBE = findBinary('ffprobe')
const PYTHON = process.env.DSH_VOICE_PYTHON || 'E:\\Python312\\python.exe'

if (!FFMPEG) {
  console.log('e2e SKIP: 没找到 ffmpeg（设 FFMPEG_PATH 或加入 PATH）')
  process.exit(0)
}

const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-voice-e2e-'))
const wavPath = path.join(tmp, 'probe.wav')

// 1 秒 440Hz 正弦波，当作"模型合成结果"
const made = spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', wavPath], { encoding: 'utf8' })
assert.equal(made.status, 0, `生成测试 wav 失败: ${made.stderr}`)
const wavBytes = readFileSync(wavPath)
assert.ok(wavBytes.length > 1000, 'wav 应有内容')

// 假 TTS：任何 POST 都回一段一样的 wav
const server = http.createServer((req, res) => {
  if (req.method !== 'POST') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end('{"ok":true}')
    return
  }
  const chunks = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8')
    let parsed = {}
    try { parsed = JSON.parse(body) } catch { /* 测试里不关心 */ }
    // 记录一下 cosyvoice 参数是否透传过来
    if (parsed.mode !== 'sft') {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: `mode 未透传，收到 ${parsed.mode}` }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': wavBytes.length })
    res.end(wavBytes)
  })
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const outDir = path.join(tmp, 'audio')
mkdirSync(outDir, { recursive: true })

const job = {
  engine: 'cosyvoice',
  texts: ['第一句测试', '第二句测试'],
  voice: '中文女',
  rate: 0,
  pitch: 0,
  volume: 0,
  outDir,
  prefix: 'line',
  endpoint: `http://127.0.0.1:${port}/tts`,
  ffmpeg: FFMPEG,
  ffprobe: FFPROBE,
  cosyvoice: { mode: 'sft', speaker: '中文女', speed: 1 },
}

// 用异步 spawn：假服务跑在本进程里，spawnSync 会阻塞事件循环把它饿死。
function runPython(job) {
  return new Promise((resolve, reject) => {
    const child = spawn(PYTHON, [TTS], {
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let out = ''
    let err = ''
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, out, err }))
    child.stdin.end(JSON.stringify(job))
  })
}

const run = await runPython(job)
server.close()

const stdout = String(run.out || '').trim()
assert.ok(stdout.startsWith('{'), `tts.py 应返回 JSON，实际: ${stdout.slice(0, 300)}\nstderr: ${run.err}`)
const result = JSON.parse(stdout)
assert.equal(result.ok, true, `合成失败: ${result.error}`)
assert.equal(result.files.length, 2)
assert.equal(result.engine, 'cosyvoice')

for (const file of result.files) {
  // 优先 mp3；精简版 ffmpeg 没有 libmp3lame 时会退到 m4a(aac)，不允许截断
  assert.ok(/\.(mp3|m4a)$/.test(file.path), `应转成 mp3/m4a，实际 ${file.path}`)
  assert.ok(existsSync(file.path), `文件不存在: ${file.path}`)
  assert.equal(file.estimated, false, '有 ffprobe 时不应是估算时长')
  assert.ok(file.seconds > 0.85 && file.seconds < 1.2, `1 秒素材不能被截断，实际 ${file.seconds}`)
}

console.log(`e2e OK: ${result.files.length} 行 → ${path.extname(result.files[0].path)}，总时长 ${result.total}s`)
console.log(`  样例: ${path.basename(result.files[0].path)} ${result.files[0].seconds}s`)