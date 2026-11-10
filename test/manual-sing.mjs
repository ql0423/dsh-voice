/** 手动验证 singCover 的编排是否跑得通（不进测试套件，按需跑）。 */
import { singCover, singStatus } from '../src/sing.js'

const status = singStatus({})
console.log('ready:', status.ready, '| repo:', status.repo, '| python:', status.python)

try {
  const result = await singCover(
    { ffmpegPath: process.env.FF, ffprobePath: process.env.FP },
    {
      song: process.argv[2] || 'E:/DeepSeek Harness/seedvc-cover/work/song/sing15.wav',
      ref: process.argv[3] || '说话样本17s干净版-mvulqrj9',
      outDir: 'E:/DeepSeek Harness/dsh-voice/tmp-sing',
      prefix: 'test',
    },
  )
  console.log('OK', JSON.stringify(result, null, 1))
} catch (error) {
  console.error('FAIL:', error.message)
  process.exit(1)
}
