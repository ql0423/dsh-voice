/**
 * 离线单元测试：不碰网络、不碰显卡、不碰 CosyVoice 模型。
 * 覆盖参考音频库、服务地址解析、克隆参数校验这三块"纯逻辑"。
 *
 * 用法：node test/unit.mjs
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = mkdtempSync(path.join(os.tmpdir(), 'dsh-voice-unit-'))
process.env.DSH_HOME = tmp

const { addRef, listRefs, removeRef, findRef, refsDir } = await import('../src/refs.js')
const { parseService } = await import('../src/service.js')
const { buildCosyVoiceOptions } = await import('../src/engine.js')

// ── 参考音频库 ──────────────────────────────────────────────────────────────
const source = path.join(tmp, 'sample.wav')
writeFileSync(source, Buffer.from('RIFF....WAVEfmt '))

assert.equal(listRefs().length, 0, '初始应为空')

const record = addRef(source, { name: '本鱼', promptText: '主人你好呀' })
assert.ok(record.id, '应生成 id')
assert.equal(record.name, '本鱼')
assert.equal(existsSync(path.join(refsDir(), record.file)), true, '文件应被复制进 refs 目录')
assert.equal(listRefs().length, 1)
assert.equal(findRef(record.id)?.promptText, '主人你好呀')

// 缺 promptText 必须拒绝：没有逐字文本，克隆一定飘
assert.throws(() => addRef(source, { name: '坏样本' }), /promptText/, '缺 promptText 应报错')

// 不存在的文件
assert.throws(() => addRef(path.join(tmp, 'nope.wav'), { promptText: 'x' }), /不存在/, '缺文件应报错')

assert.equal(removeRef(record.id)?.id, record.id)
assert.equal(listRefs().length, 0, '删除后应为空')

// ── 服务地址解析 ────────────────────────────────────────────────────────────
const local = parseService({ cosyvoiceUrl: 'http://127.0.0.1:9000/tts' })
assert.equal(local.base, 'http://127.0.0.1:9000')
assert.equal(local.port, 9000)
assert.equal(local.remote, false)

const remote = parseService({ cosyvoiceUrl: 'http://192.168.1.9:8849/tts' })
assert.equal(remote.remote, true, '非回环地址应识别为远端')

const fallback = parseService({})
assert.equal(fallback.port, 8849, '默认端口 8849')

// ── 克隆参数校验 ────────────────────────────────────────────────────────────
assert.throws(
  () => buildCosyVoiceOptions({ cosyvoiceMode: 'clone', cosyvoiceRef: 'missing' }, {}),
  /参考音频/,
  'clone 缺参考音频应给出可读提示',
)

assert.throws(
  () => buildCosyVoiceOptions({ cosyvoiceMode: 'sft', cosyvoiceSpeaker: '' }, {}),
  /说话人/,
  'sft 缺说话人应报错',
)

const sft = buildCosyVoiceOptions({ cosyvoiceMode: 'sft', cosyvoiceSpeaker: '中文女' }, {})
assert.equal(sft.mode, 'sft')
assert.equal(sft.speaker, '中文女')

// rate 映射成 speed：+10% → 1.1
const speed = buildCosyVoiceOptions({ cosyvoiceMode: 'sft', cosyvoiceSpeaker: '中文女', rate: 10 }, {})
assert.equal(Math.round(speed.speed * 100) / 100, 1.1)

// ── 模型目录预检（3.0 适配的另一半）────────────────────────────────────────
const { preflight } = await import('../src/service.js')
const emptyModel = path.join(tmp, 'model-empty')
mkdirSync(emptyModel, { recursive: true })

// 目录空着：要明确说"模型没下完"，而不是让用户对着 yaml not found 猜
const report = preflight({ cosyvoiceModelDir: emptyModel, cosyvoiceRepo: tmp })
assert.equal(report.ok, false)
assert.ok(
  report.problems.some((item) => /cosyvoice3\.yaml/.test(item)),
  `应提示缺少 cosyvoice3.yaml，实际: ${JSON.stringify(report.problems)}`,
)

writeFileSync(path.join(emptyModel, 'cosyvoice3.yaml'), 'x')
const okReport = preflight({ cosyvoiceModelDir: emptyModel, cosyvoiceRepo: tmp })
assert.ok(
  !okReport.problems.some((item) => /cosyvoice3\.yaml/.test(item)),
  '有 yaml 后不应再报缺模型',
)

console.log('unit OK: refs / service / cosyvoice options / 3.0 预检')