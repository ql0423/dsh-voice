import { createTools } from '../src/tools.js'
import { DEFAULT_SETTINGS } from '../src/presets.js'

const state = {
  value: { ...DEFAULT_SETTINGS, voice: 'zh-CN-XiaoyiNeural' },
  read() { return this.value },
  async write(patch) { this.value = { ...this.value, ...patch }; return this.value },
}
const tools = createTools({ logger: console }, state)
const preview = tools.find(tool => tool.name === 'voice_preview')
console.log(await preview.execute({ text: '本鱼试音，一二三。', play: true }))