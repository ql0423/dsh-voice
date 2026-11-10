/** 手动验证：voice_set 能不能改唱歌字段（不进测试套件）。 */
import { createTools } from '../src/tools.js'

const base = {
  engine: 'edge', voice: 'zh-CN-XiaoyiNeural', rate: 0, pitch: 0, volume: 0,
  styleHint: '', httpEndpoint: '', pythonPath: '', ffprobePath: '', ffmpegPath: '',
  outDir: '', previewText: 'hi', cosyvoiceUrl: 'http://127.0.0.1:8849/tts',
  cosyvoiceMode: 'clone', cosyvoiceSpeaker: '中文女', cosyvoiceRef: '说话样本17s干净版-mvulqrj9',
  cosyvoiceInstruct: '', cosyvoiceRepo: '', cosyvoicePython: '', cosyvoiceModelDir: '',
  cosyvoiceFp16: true, seedvcRepo: '', seedvcPython: '', seedvcModel: '',
}

const tools = createTools({}, {
  read: () => base,
  write: async patch => ({ ...base, ...patch }),
})

const set = tools.find(tool => tool.name === 'voice_set')
if (!set) {
  console.error('FAIL: voice_set 不存在')
  process.exit(1)
}

const out = await set.execute({ seedvcRepo: 'E:/DeepSeek Harness/Seed-VC', seedvcModel: 'E:/x/y.pth' })
console.log(out)
