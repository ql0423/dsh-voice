/**
 * 本地冒烟测试：不装插件，直接跑工具实现，验证引擎、路径、timing.json。
 * 用法：node test/smoke.mjs
 */
import { createTools } from '../src/tools.js'
import { engineStatus } from '../src/engine.js'
import { DEFAULT_SETTINGS } from '../src/presets.js'
import { readFileSync, rmSync } from 'node:fs'
import path from 'node:path'

const OUT = path.resolve('_test', 'audio')
try { rmSync(path.resolve('_test'), { recursive: true, force: true }) } catch { /* first run */ }

const state = {
  value: { ...DEFAULT_SETTINGS, voice: 'zh-CN-XiaoyiNeural', rate: 6, pitch: 4, styleHint: '语气俏皮软糯' },
  read() { return this.value },
  async write(patch) { this.value = { ...this.value, ...patch }; return this.value },
}

const ctx = { logger: { info: console.log, warn: console.warn } }
const tools = createTools(ctx, state)
const byName = Object.fromEntries(tools.map(tool => [tool.name, tool]))

console.log('== engine status ==')
console.log(engineStatus(state.value))

console.log('\n== voice_status ==')
console.log(await byName.voice_status.execute({}))

console.log('\n== voice_narrate ==')
const report = await byName.voice_narrate.execute({
  lines: [
    '让你的 DSH，像你一样操作电脑。看屏幕，点鼠标，敲键盘。',
    '先说看。有控件的程序，它读控件树：按钮叫什么、能不能点，全是文字。',
    '让 AI 真的坐上你的椅子。dsh-screen，开源，MIT。',
  ],
  outDir: OUT,
})
console.log(report)

const timing = JSON.parse(readFileSync(path.join(OUT, 'timing.json'), 'utf8'))
console.log('\n== timing.json ==')
console.log(JSON.stringify({ voice: timing.voice, total: timing.total, lines: timing.lines }, null, 2))

const ok = timing.lines.length === 3 && timing.total > 0 && timing.lines.every(line => line.seconds > 0)
console.log(ok ? '\nSMOKE OK' : '\nSMOKE FAILED')
process.exit(ok ? 0 : 1)