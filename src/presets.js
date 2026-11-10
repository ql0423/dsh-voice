/**
 * 音色目录与预设。
 *
 * edge-tts 的 zh 音色只有 12 个（含粤语/台湾/东北/陕西），这里把它们整理成
 * agent 与设置页都能读的元数据：id、中文名、性别、口音、性格标签、适用场景。
 * 预设（presets）是"一句话切到位"的组合：音色 + 语速 + 音调 + 风格提示。
 */

/** edge-tts 中华语区音色（2026-10 实测 7.3.1 的完整列表）。 */
export const VOICE_CATALOG = [
  { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓', gender: '女', locale: '普通话', tags: ['温暖', '自然'], note: '通用女声，宣传片/纪录片旁白最稳' },
  { id: 'zh-CN-XiaoyiNeural', name: '晓伊', gender: '女', locale: '普通话', tags: ['活泼', '少女'], note: '俏皮灵动，适合轻松向、产品种草' },
  { id: 'zh-CN-YunjianNeural', name: '云健', gender: '男', locale: '普通话', tags: ['浑厚', '激情'], note: '气势足，适合大片预告、力量型宣传片' },
  { id: 'zh-CN-YunxiNeural', name: '云希', gender: '男', locale: '普通话', tags: ['阳光', '少年'], note: '年轻有朝气，适合科技产品、教程' },
  { id: 'zh-CN-YunxiaNeural', name: '云夏', gender: '男', locale: '普通话', tags: ['软萌', '可爱'], note: '少年感强，适合动画、萌系内容' },
  { id: 'zh-CN-YunyangNeural', name: '云扬', gender: '男', locale: '普通话', tags: ['专业', '沉稳'], note: '新闻播报质感，适合企业介绍、严肃题材' },
  { id: 'zh-CN-liaoning-XiaobeiNeural', name: '晓北', gender: '女', locale: '东北话', tags: ['幽默', '接地气'], note: '东北大碴子味，适合搞笑、生活流' },
  { id: 'zh-CN-shaanxi-XiaoniNeural', name: '晓妮', gender: '女', locale: '陕西话', tags: ['明亮', '方言'], note: '陕西口音，适合地域文化、民俗内容' },
  { id: 'zh-HK-HiuGaaiNeural', name: '曉佳', gender: '女', locale: '粤语', tags: ['亲和', '港风'], note: '粤语女声，适合大湾区受众' },
  { id: 'zh-HK-HiuMaanNeural', name: '曉曼', gender: '女', locale: '粤语', tags: ['温柔', '港风'], note: '粤语女声，偏柔和' },
  { id: 'zh-HK-WanLungNeural', name: '雲龍', gender: '男', locale: '粤语', tags: ['稳重', '港风'], note: '粤语男声' },
  { id: 'zh-TW-HsiaoChenNeural', name: '曉臻', gender: '女', locale: '台湾腔', tags: ['亲和', '台味'], note: '台湾女声，适合生活、文创' },
  { id: 'zh-TW-HsiaoYuNeural', name: '曉雨', gender: '女', locale: '台湾腔', tags: ['甜美', '台味'], note: '台湾女声，偏甜' },
  { id: 'zh-TW-YunJheNeural', name: '雲哲', gender: '男', locale: '台湾腔', tags: ['温和', '台味'], note: '台湾男声' },
]

/**
 * 预设：一键把音色 + 语速 + 音调 + 风格提示打包。
 * rate/pitch 为相对值（% / Hz），与 edge-tts 的 "+8%"、"+2Hz" 同义。
 */
export const PRESETS = [
  { id: 'whale', name: '鲸鱼娘', emoji: '🐋', voice: 'zh-CN-XiaoyiNeural', rate: 6, pitch: 4, styleHint: '语气俏皮软糯，像在对主人撒娇，句尾轻轻上扬' },
  { id: 'promo', name: '宣传片旁白', emoji: '🎬', voice: 'zh-CN-YunxiNeural', rate: 8, pitch: 0, styleHint: '干净利落的科技产品旁白，短句推进，不拖腔' },
  { id: 'epic', name: '大片预告', emoji: '💥', voice: 'zh-CN-YunjianNeural', rate: 2, pitch: -2, styleHint: '厚重沉稳，句末压住，留白给画面' },
  { id: 'warm', name: '温柔旁白', emoji: '🌙', voice: 'zh-CN-XiaoxiaoNeural', rate: -4, pitch: 0, styleHint: '温柔亲和的纪录片旁白，气息平稳，娓娓道来' },
  { id: 'news', name: '新闻播报', emoji: '📺', voice: 'zh-CN-YunyangNeural', rate: 4, pitch: 0, styleHint: '标准新闻播报，字正腔圆，句读清晰' },
  { id: 'cute', name: '软萌少年', emoji: '🍬', voice: 'zh-CN-YunxiaNeural', rate: 6, pitch: 3, styleHint: '软萌可爱，语速偏快，尾音轻' },
  { id: 'northeast', name: '东北唠嗑', emoji: '🧣', voice: 'zh-CN-liaoning-XiaobeiNeural', rate: 4, pitch: 0, styleHint: '东北话唠嗑，幽默接地气，别端着' },
]

/** 引擎目录：设置页按这个渲染，文档也照这个解释。 */
export const ENGINE_CATALOG = [
  { id: 'edge', name: 'edge-tts', note: '云端、免装模型、14 个华语音色；不占显卡，联网即可。' },
  { id: 'cosyvoice', name: 'CosyVoice（本地克隆）', note: 'Fun-CosyVoice3 零样本克隆 + 9 语言 / 18 方言 / 情绪指令；需要 NVIDIA 显卡、本地模型与常驻服务。' },
  { id: 'http', name: '自定义 HTTP', note: '接 GPT-SoVITS / FishSpeech / 自建服务，只要 POST 回来音频字节或 audio_base64。' },
]

/** CosyVoice 的推理模式。 */
export const COSY_MODES = [
  { id: 'clone', name: '克隆参考音频', note: '用一段 5–15 秒人声克隆音色（需要参考音频 + 逐字文本）' },
  { id: 'sft', name: '预训练音色', note: '用模型自带的说话人，不依赖参考音频' },
  { id: 'instruct', name: '指令控制', note: '在克隆的基础上用一句话控制方言/情绪/语速；CosyVoice3 还可加 <|zh|> 这类语言标签' },
  { id: 'cross_lingual', name: '跨语种', note: '参考音频说中文，合成外语' },
]

/** 默认配置（Config 与运行期兜底共用）。 */
export const DEFAULT_SETTINGS = {
  enabled: true,
  engine: 'edge',
  voice: 'zh-CN-XiaoxiaoNeural',
  rate: 0,
  pitch: 0,
  volume: 0,
  styleHint: '',
  httpEndpoint: '',
  pythonPath: '',
  ffprobePath: '',
  ffmpegPath: '',
  outDir: '',
  previewText: '主人你好，这是本鱼给你配的旁白音色，听清楚了吗？',
  cosyvoiceUrl: 'http://127.0.0.1:8849/tts',
  cosyvoiceMode: 'clone',
  cosyvoiceSpeaker: '中文女',
  cosyvoiceRef: '',
  cosyvoiceInstruct: '',
  cosyvoiceRepo: '',
  cosyvoicePython: '',
  cosyvoiceModelDir: '',
  cosyvoiceFp16: true,
}

/** 按 id 找音色元数据。 */
export function findVoice(id) {
  return VOICE_CATALOG.find(v => v.id === id) ?? null
}

/** 按 id 找预设。 */
export function findPreset(id) {
  return PRESETS.find(p => p.id === id) ?? null
}

/** 把音色元数据渲染成一行人类可读文本。 */
export function voiceLine(v) {
  const tags = v.tags?.length ? ` · ${v.tags.join('/')}` : ''
  return `${v.id}  ${v.name}（${v.gender}/${v.locale}${tags}）${v.note ? ` — ${v.note}` : ''}`
}