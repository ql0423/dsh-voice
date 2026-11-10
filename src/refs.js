/**
 * 参考音频库（克隆音色的"素材"）。
 *
 * CosyVoice 的零样本克隆要两样东西：一段 5–15 秒的干净人声，以及它逐字对应的文本。
 * 这两样都存到这里，按 id 取用；视频工程只引用 id，不关心文件在哪。
 *
 * 位置：$DSH_HOME/voice/refs/，索引 refs.json。
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const AUDIO_EXTENSIONS = new Set(['.wav', '.mp3', '.m4a', '.flac', '.ogg', '.opus'])

export function voiceHome() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'voice')
}

export function refsDir() {
  const dir = path.join(voiceHome(), 'refs')
  mkdirSync(dir, { recursive: true })
  return dir
}

function indexFile() {
  return path.join(refsDir(), '..', 'refs.json')
}

export function listRefs() {
  let parsed = []
  try {
    parsed = JSON.parse(readFileSync(indexFile(), 'utf8'))
  } catch {
    parsed = []
  }
  if (!Array.isArray(parsed)) return []
  return parsed.filter(item => item && item.id && item.file && existsSync(path.join(refsDir(), item.file)))
}

function writeIndex(items) {
  writeFileSync(indexFile(), JSON.stringify(items, null, 2), 'utf8')
  return items
}

function slug(text) {
  return String(text || 'ref')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'ref'
}

export function findRef(id) {
  return listRefs().find(item => item.id === id) ?? null
}

/**
 * 导入一段参考音频。
 * @param sourcePath - 源文件绝对路径（wav/mp3/m4a/flac/ogg）。
 * @param options - { name, promptText }。
 */
export function addRef(sourcePath, options = {}) {
  const source = path.resolve(String(sourcePath || ''))
  if (!existsSync(source) || !statSync(source).isFile()) {
    throw new Error(`参考音频不存在: ${source}`)
  }
  const extension = path.extname(source).toLowerCase()
  if (!AUDIO_EXTENSIONS.has(extension)) {
    throw new Error(`不支持的音频格式 ${extension || '(无扩展名)'}；请用 wav / mp3 / m4a / flac / ogg`)
  }
  const size = statSync(source).size
  if (size > 30 * 1024 * 1024) throw new Error(`参考音频过大（${(size / 1048576).toFixed(1)}MB），请裁到 15 秒以内`)
  const name = String(options.name || path.basename(source, extension)).slice(0, 60)
  const promptText = String(options.promptText || '').trim()
  if (!promptText) {
    throw new Error('必须提供 promptText：参考音频里逐字说的话。差一个字，克隆出来的音色就会飘。')
  }

  const items = listRefs()
  const id = `${slug(name)}-${Date.now().toString(36)}`
  const fileName = `${id}${extension}`
  copyFileSync(source, path.join(refsDir(), fileName))
  const record = {
    id,
    name,
    file: fileName,
    promptText,
    size,
    createdAt: new Date().toISOString(),
  }
  items.push(record)
  writeIndex(items)
  return record
}

export function removeRef(id) {
  const items = listRefs()
  const record = items.find(item => item.id === id)
  if (!record) return null
  try { unlinkSync(path.join(refsDir(), record.file)) } catch { /* file already gone */ }
  writeIndex(items.filter(item => item.id !== id))
  return record
}

/** 给工具与 UI 返回的绝对路径。 */
export function refFilePath(record) {
  return record ? path.join(refsDir(), record.file) : ''
}

/** 目录里有多少个音频文件（不经过索引），用于提示"把文件丢进来"的用法。 */
export function looseAudioFiles() {
  try {
    return readdirSync(refsDir()).filter(name => AUDIO_EXTENSIONS.has(path.extname(name).toLowerCase()))
  } catch {
    return []
  }
}