/**
 * dsh-voice 浏览器侧（dsh.client 声明，包入口 dsh-voice/client）。
 *
 * 设置页「视频配音」：
 *   - 引擎三选：edge-tts / CosyVoice（本地克隆）/ 自定义 HTTP；
 *   - edge：14 个华语音色 + 7 个预设；
 *   - CosyVoice：服务启停、克隆 / 预训练 / 指令 / 跨语种四种模式、参考音频导入；
 *   - 试听：主机合成、浏览器播放（base64 → data URL）；
 *   - 保存 / 还原。
 *
 * 数据通道：插件自有 typert Remote 命名空间 `videoVoice`。
 * 0.2.x 三条硬约束（踩过坑，依据运行时实现）：
 *   1. 挂载必须由 async apply 自身 await 并 return disposer，不要包 ctx.effect；
 *   2. 读 ctx.remote.videoVoice 前必须 ctx.inject(['remote.videoVoice'], cb)；
 *   3. 注入在 $mount 之后发起，否则自依赖死锁。
 */
window.__ModuleLoader__.load({
  id: 'dsh-voice',
  factory: (require) => {
    const React = require('react')
    const { useSyncExternalStore, useState, useCallback, useEffect, useRef } = React

    // ── typert Remote 描述符（id 必须与主机 src/remote.js 一一对应）────────────
    const strictCodec = (typeSymbol) => ({ mode: 'strict', typeSymbol, create: () => ({}) })
    const resultCodec = (typeSymbol) => ({ mode: 'src-json', typeSymbol })
    const wireArgs = (name) => [{ name, wire: name, source: 'json', codec: strictCodec(`dsh-voice#${name}`) }]
    const VOICE_INVOCATIONS = [
      { id: 'dsh-voice#videoVoice/getState', service: 'videoVoice', namespace: 'videoVoice', method: 'getState', invocation: { kind: 'direct' }, parameters: [], result: resultCodec('dsh-voice#VideoVoiceState') },
      { id: 'dsh-voice#videoVoice/setConfig', service: 'videoVoice', namespace: 'videoVoice', method: 'setConfig', invocation: { kind: 'direct' }, parameters: wireArgs('patch'), result: resultCodec('dsh-voice#VideoVoiceState') },
      { id: 'dsh-voice#videoVoice/refs', service: 'videoVoice', namespace: 'videoVoice', method: 'refs', invocation: { kind: 'direct' }, parameters: wireArgs('args'), result: resultCodec('dsh-voice#VideoVoiceRefs') },
      { id: 'dsh-voice#videoVoice/service', service: 'videoVoice', namespace: 'videoVoice', method: 'service', invocation: { kind: 'direct' }, parameters: wireArgs('args'), result: resultCodec('dsh-voice#VideoVoiceServiceResult') },
      { id: 'dsh-voice#videoVoice/preview', service: 'videoVoice', namespace: 'videoVoice', method: 'preview', invocation: { kind: 'direct' }, parameters: wireArgs('args'), result: resultCodec('dsh-voice#VideoVoicePreview') },
    ]
    const VOICE_REMOTE = { package: 'dsh-voice', descriptors: VOICE_INVOCATIONS }

    const styles = {
      page: { display: 'flex', flexDirection: 'column', gap: '14px', padding: '4px 0', maxWidth: '780px' },
      card: { border: '1px solid var(--dsw-alias-border-strong, rgba(128,128,128,.3))', borderRadius: '12px', padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '10px' },
      row: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' },
      col: { display: 'flex', flexDirection: 'column', gap: '8px' },
      title: { fontSize: '15px', fontWeight: 600 },
      hint: { fontSize: '13px', opacity: 0.72, lineHeight: '1.65' },
      label: { fontSize: '12px', opacity: 0.62, minWidth: '56px' },
      select: { background: 'transparent', border: '1px solid var(--dsw-alias-border-strong, rgba(128,128,128,.3))', borderRadius: '8px', padding: '5px 8px', color: 'inherit', fontSize: '13px', fontFamily: 'inherit', flex: 1, minWidth: '220px' },
      input: { background: 'transparent', border: '1px solid var(--dsw-alias-border-strong, rgba(128,128,128,.3))', borderRadius: '8px', padding: '5px 8px', color: 'inherit', fontSize: '13px', fontFamily: 'inherit', flex: 1, minWidth: '180px' },
      button: { border: '1px solid var(--dsw-alias-border-strong, rgba(128,128,128,.3))', background: 'transparent', color: 'inherit', borderRadius: '8px', padding: '4px 10px', fontSize: '13px', cursor: 'pointer', fontFamily: 'inherit' },
      buttonPrimary: { border: 'none', background: 'var(--dsw-specific-accent, #4d6bfe)', color: '#fff', borderRadius: '8px', padding: '5px 14px', fontSize: '13px', cursor: 'pointer', fontFamily: 'inherit' },
      buttonOn: { borderColor: 'var(--dsw-specific-accent, #4d6bfe)', color: 'var(--dsw-specific-accent, #4d6bfe)' },
      badge: { fontSize: '12px', padding: '1px 8px', borderRadius: '99px', background: 'var(--dsw-specific-accent, #4d6bfe)', color: '#fff' },
      slider: { flex: 1, minWidth: '150px', accentColor: 'var(--dsw-specific-accent, #4d6bfe)' },
      value: { fontSize: '12px', minWidth: '52px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' },
      error: { color: '#d33', fontSize: '13px', lineHeight: '1.6' },
      ok: { color: '#2a8a4a', fontSize: '13px', lineHeight: '1.6' },
      dot: (on) => ({ width: '8px', height: '8px', borderRadius: '99px', background: on ? '#2a8a4a' : '#c33', display: 'inline-block', marginRight: '6px' }),
      tabs: { display: 'flex', gap: '8px', flexWrap: 'wrap' },
    }

    function createVoiceStore(getRemote) {
      let snapshot = { status: 'loading', value: undefined }
      const listeners = new Set()
      const emit = () => { for (const listener of [...listeners]) listener() }
      const settle = (next) => { snapshot = next; emit() }
      const call = async (fn) => {
        const remote = getRemote()
        if (remote === undefined) {
          settle({ status: 'unavailable', value: undefined, error: 'videoVoice Remote 未挂载' })
          return undefined
        }
        try {
          return await fn(remote)
        } catch (error) {
          settle({ status: 'unavailable', value: undefined, error: String(error && error.message ? error.message : error) })
          return undefined
        }
      }
      const unwrap = (res, fallback) => {
        if (!res) throw new Error(fallback)
        if (!res.ok) throw new Error(res.error?.message ?? fallback)
        return res.value
      }
      return {
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        getSnapshot: () => snapshot,
        fail(error) {
          settle({ status: 'unavailable', value: undefined, error: String(error && error.message ? error.message : error) })
        },
        async load() {
          const res = await call((r) => r.getState())
          if (res === undefined) return
          if (res.ok) settle({ status: 'ready', value: res.value })
          else settle({ status: 'unavailable', value: undefined, error: res.error?.message ?? '读取失败' })
        },
        async save(patch) {
          const res = await call((r) => r.setConfig(patch))
          if (res === undefined) return undefined
          if (!res.ok) throw new Error(res.error?.message ?? '保存失败')
          settle({ status: 'ready', value: res.value })
          return res.value
        },
        async refs(payload) {
          const remote = getRemote()
          if (remote === undefined) throw new Error('videoVoice Remote 未挂载')
          return unwrap(await remote.refs(payload), '参考音频操作失败')
        },
        async service(payload) {
          const remote = getRemote()
          if (remote === undefined) throw new Error('videoVoice Remote 未挂载')
          return unwrap(await remote.service(payload), '服务操作失败')
        },
        async preview(payload) {
          const remote = getRemote()
          if (remote === undefined) throw new Error('videoVoice Remote 未挂载')
          return unwrap(await remote.preview(payload), '试听失败')
        },
      }
    }

    const Field = ({ label, children }) =>
      React.createElement('div', { style: styles.row },
        React.createElement('span', { style: styles.label }, label),
        children,
      )

    const Toggle = ({ value, onChange, options }) =>
      React.createElement('div', { style: styles.tabs },
        (options || []).map((option) =>
          React.createElement('button', {
            key: option.id,
            style: { ...styles.button, ...(value === option.id ? styles.buttonOn : {}) },
            onClick: () => onChange(option.id),
            title: option.note || '',
          }, option.name),
        ),
      )

    function VoiceSection({ store }) {
      const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot)
      const data = snapshot.value
      const [draft, setDraft] = useState(null)
      const [previewText, setPreviewText] = useState('')
      const [audio, setAudio] = useState(null)
      const [busy, setBusy] = useState('')
      const [message, setMessage] = useState(null)
      const [refName, setRefName] = useState('')
      const [refPrompt, setRefPrompt] = useState('')
      const [refUpload, setRefUpload] = useState(null)
      const audioRef = useRef(null)
      const fileRef = useRef(null)

      useEffect(() => {
        if (data && draft === null) setDraft({ ...data.config })
      }, [data, draft])

      const setField = useCallback((key, value) => {
        setDraft((current) => ({ ...(current ?? {}), [key]: value }))
        setMessage(null)
      }, [])

      const save = useCallback(async () => {
        if (!draft) return
        setBusy('save')
        setMessage(null)
        try {
          await store.save({
            engine: draft.engine,
            voice: draft.voice,
            rate: Number(draft.rate) || 0,
            pitch: Number(draft.pitch) || 0,
            volume: Number(draft.volume) || 0,
            styleHint: draft.styleHint ?? '',
            httpEndpoint: draft.httpEndpoint ?? '',
            cosyvoiceUrl: draft.cosyvoiceUrl ?? '',
            cosyvoiceMode: draft.cosyvoiceMode,
            cosyvoiceSpeaker: draft.cosyvoiceSpeaker ?? '',
            cosyvoiceRef: draft.cosyvoiceRef ?? '',
            cosyvoiceInstruct: draft.cosyvoiceInstruct ?? '',
            cosyvoiceRepo: draft.cosyvoiceRepo ?? '',
            cosyvoicePython: draft.cosyvoicePython ?? '',
            cosyvoiceModelDir: draft.cosyvoiceModelDir ?? '',
            cosyvoiceFp16: Boolean(draft.cosyvoiceFp16),
          })
          setMessage({ kind: 'ok', text: '已保存。下一次合成就用这套配置。' })
        } catch (error) {
          setMessage({ kind: 'error', text: `保存失败：${error.message}` })
        } finally {
          setBusy('')
        }
      }, [draft, store])

      const preview = useCallback(async () => {
        if (!draft) return
        setBusy('preview')
        setMessage(null)
        try {
          const result = await store.preview({
            text: previewText || undefined,
            engine: draft.engine,
            voice: draft.voice,
            rate: Number(draft.rate) || 0,
            pitch: Number(draft.pitch) || 0,
            cosyvoiceMode: draft.cosyvoiceMode,
            cosyvoiceRef: draft.cosyvoiceRef,
            cosyvoiceInstruct: draft.cosyvoiceInstruct,
          })
          setAudio({
            src: `data:${result.mime};base64,${result.audio}`,
            seconds: result.seconds,
            name: result.voiceName || result.voice,
            text: result.text,
          })
        } catch (error) {
          setMessage({ kind: 'error', text: `试听失败：${error.message}` })
        } finally {
          setBusy('')
        }
      }, [draft, previewText, store])

      const controlService = useCallback(async (action) => {
        setBusy(`service:${action}`)
        setMessage(null)
        try {
          const result = await store.service({ action, timeoutMs: action === 'start' ? 180000 : 5000 })
          setMessage({ kind: 'ok', text: result.message || '完成' })
          await store.load()
        } catch (error) {
          setMessage({ kind: 'error', text: `服务${action === 'start' ? '启动' : action === 'stop' ? '停止' : '刷新'}失败：${error.message}` })
        } finally {
          setBusy('')
        }
      }, [store])

      const pickRefFile = useCallback((event) => {
        const file = event.target.files?.[0]
        if (!file) return
        if (file.size > 20 * 1024 * 1024) {
          setMessage({ kind: 'error', text: '文件超过 20MB，请裁到 15 秒以内' })
          return
        }
        const reader = new FileReader()
        reader.onload = () => {
          const base64 = String(reader.result).split(',')[1] || ''
          setRefUpload({ fileName: file.name, base64 })
          if (!refName) setRefName(file.name.replace(/\.[^.]+$/, ''))
          setMessage({ kind: 'ok', text: `已选择 ${file.name}，填好文本后点「导入」` })
        }
        reader.readAsDataURL(file)
      }, [refName])

      const addRef = useCallback(async () => {
        if (!refUpload) {
          setMessage({ kind: 'error', text: '先选一个音频文件' })
          return
        }
        if (!refPrompt.trim()) {
          setMessage({ kind: 'error', text: '必须填参考音频里逐字说的话（promptText）' })
          return
        }
        setBusy('ref:add')
        setMessage(null)
        try {
          const result = await store.refs({
            action: 'upload',
            fileName: refUpload.fileName,
            base64: refUpload.base64,
            name: refName || refUpload.fileName,
            promptText: refPrompt.trim(),
          })
          setMessage({ kind: 'ok', text: result.message || '已导入' })
          setRefUpload(null)
          setRefPrompt('')
          if (fileRef.current) fileRef.current.value = ''
          await store.load()
        } catch (error) {
          setMessage({ kind: 'error', text: `导入失败：${error.message}` })
        } finally {
          setBusy('')
        }
      }, [refUpload, refPrompt, refName, store])

      const removeRef = useCallback(async (id) => {
        setBusy(`ref:remove:${id}`)
        try {
          await store.refs({ action: 'remove', id })
          await store.load()
        } catch (error) {
          setMessage({ kind: 'error', text: `删除失败：${error.message}` })
        } finally {
          setBusy('')
        }
      }, [store])

      useEffect(() => {
        if (audio && audioRef.current) {
          void Promise.resolve(audioRef.current.play()).catch(() => {})
        }
      }, [audio])

      if (snapshot.status === 'loading') {
        return React.createElement('div', { style: styles.page }, React.createElement('div', { style: styles.hint }, '正在读取视频旁白配置…'))
      }
      if (snapshot.status === 'unavailable' || !data) {
        return React.createElement('div', { style: styles.page },
          React.createElement('div', { style: styles.card },
            React.createElement('div', { style: styles.title }, '视频配音'),
            React.createElement('div', { style: styles.error }, snapshot.error ?? '配置不可用'),
          ),
        )
      }

      const current = draft ?? data.config
      const engine = current.engine || 'edge'
      const engines = data.engines || []
      const modes = data.modes || []
      const refs = data.refs || []
      const health = data.service || {}
      const env = data.environment || {}
      const isCosy = engine === 'cosyvoice'

      const locales = []
      for (const voice of data.voices || []) {
        const group = locales.find((item) => item.locale === voice.locale)
        if (group) group.items.push(voice)
        else locales.push({ locale: voice.locale, items: [voice] })
      }

      const panel = []

      if (engine === 'edge') {
        panel.push(React.createElement('div', { key: 'edge', style: styles.card },
          React.createElement('div', { style: styles.title }, '预设'),
          React.createElement('div', { style: styles.row },
            (data.presets || []).map((preset) =>
              React.createElement('button', {
                key: preset.id,
                style: { ...styles.button, ...(current.voice === preset.voice ? styles.buttonOn : {}) },
                onClick: () => {
                  setDraft((value) => ({ ...value, voice: preset.voice, rate: preset.rate, pitch: preset.pitch, styleHint: preset.styleHint ?? '' }))
                  setMessage({ kind: 'ok', text: `已套用「${preset.name}」，点保存后生效` })
                },
              }, `${preset.emoji ?? ''} ${preset.name}`),
            ),
          ),
          React.createElement(Field, { label: '音色' },
            React.createElement('select', {
              style: styles.select,
              value: current.voice,
              onChange: (event) => setField('voice', event.target.value),
            },
              locales.map((group) => React.createElement('optgroup', { key: group.locale, label: group.locale },
                group.items.map((voice) => React.createElement('option', { key: voice.id, value: voice.id },
                  `${voice.name} · ${voice.gender} · ${(voice.tags || []).join('/')}`)))),
            ),
          ),
        ))
      }

      if (isCosy) {
        panel.push(React.createElement('div', { key: 'cosy', style: styles.card },
          React.createElement('div', { style: styles.row },
            React.createElement('div', { style: styles.title }, 'CosyVoice 本地服务'),
            React.createElement('span', { style: styles.hint },
              React.createElement('span', { style: styles.dot(health.ready) }),
              health.running && health.ready ? `运行中 · ${health.model || 'CosyVoice'}` : (health.running ? '启动中' : '未运行'),
            ),
            React.createElement('button', { style: styles.button, disabled: busy === 'service:start', onClick: () => controlService('start') },
              busy === 'service:start' ? '启动中…' : '启动服务'),
            React.createElement('button', { style: styles.button, disabled: busy === 'service:stop', onClick: () => controlService('stop') }, '停止'),
            React.createElement('button', { style: styles.button, disabled: busy === 'service:status', onClick: () => controlService('status') }, '刷新'),
          ),
          React.createElement('div', { style: styles.hint },
            health.running && health.ready
              ? `地址 ${health.base}　音色 ${(health.speakers || []).length} 个${health.speakers?.length ? `：${health.speakers.join(' / ')}` : ''}`
              : `地址 ${health.base || '—'}　首次启动要加载模型，约 30–90 秒；日志：${health.log || '（未知）'}`,
          ),
          React.createElement(Field, { label: '模式' },
            React.createElement(Toggle, {
              value: current.cosyvoiceMode,
              onChange: (value) => setField('cosyvoiceMode', value),
              options: modes.map((mode) => ({ id: mode.id, name: mode.name, note: mode.note })),
            }),
          ),
          React.createElement('div', { style: styles.hint }, modes.find((mode) => mode.id === current.cosyvoiceMode)?.note || ''),
          current.cosyvoiceMode === 'sft'
            ? React.createElement(Field, { label: '说话人' },
              (health.speakers || []).length
                ? React.createElement('select', {
                  style: styles.select,
                  value: current.cosyvoiceSpeaker,
                  onChange: (event) => setField('cosyvoiceSpeaker', event.target.value),
                }, (health.speakers || []).map((name) => React.createElement('option', { key: name, value: name }, name)))
                : React.createElement('input', { style: styles.input, value: current.cosyvoiceSpeaker, placeholder: '中文女', onChange: (event) => setField('cosyvoiceSpeaker', event.target.value) }),
            )
            : null,
          current.cosyvoiceMode === 'instruct'
            ? React.createElement(Field, { label: '指令' },
              React.createElement('input', {
                style: styles.input,
                value: current.cosyvoiceInstruct,
                placeholder: '用四川话说这句话 / 语气兴奋一点',
                onChange: (event) => setField('cosyvoiceInstruct', event.target.value),
              }),
            )
            : null,
          current.cosyvoiceMode !== 'sft'
            ? React.createElement(Field, { label: '参考音频' },
              refs.length
                ? React.createElement('select', {
                  style: styles.select,
                  value: current.cosyvoiceRef,
                  onChange: (event) => setField('cosyvoiceRef', event.target.value),
                },
                  React.createElement('option', { value: '' }, '（未选择）'),
                  refs.map((item) => React.createElement('option', { key: item.id, value: item.id }, `${item.name} · ${item.id}`)),
                )
                : React.createElement('span', { style: styles.hint }, '还没有参考音频，先在下面导入一段'),
            )
            : null,
          React.createElement('div', { style: { ...styles.col, borderTop: '1px dashed rgba(128,128,128,.35)', paddingTop: '10px' } },
            React.createElement('div', { style: styles.title }, '导入参考音频'),
            React.createElement('div', { style: styles.hint }, '克隆要求：5–15 秒干净人声，且文本与音频逐字一致。'),
            React.createElement('div', { style: styles.row },
              React.createElement('input', { style: styles.input, value: refName, placeholder: '名字，如「本鱼」', onChange: (event) => setRefName(event.target.value) }),
              React.createElement('input', { type: 'file', accept: 'audio/*', ref: fileRef, onChange: pickRefFile }),
            ),
            React.createElement('div', { style: styles.row },
              React.createElement('input', {
                style: styles.input,
                value: refPrompt,
                placeholder: '这段音频里逐字说的话（必填）',
                onChange: (event) => setRefPrompt(event.target.value),
              }),
              React.createElement('button', { style: styles.buttonPrimary, disabled: busy === 'ref:add', onClick: addRef },
                busy === 'ref:add' ? '导入中…' : '导入'),
            ),
            refs.length
              ? React.createElement('div', { style: styles.col },
                refs.map((item) => React.createElement('div', { key: item.id, style: styles.row },
                  React.createElement('span', { style: { ...styles.hint, flex: 1 } }, `${item.name} · ${item.promptText}`),
                  React.createElement('button', { style: styles.button, disabled: busy === `ref:remove:${item.id}`, onClick: () => removeRef(item.id) }, '删除'),
                )),
              )
              : null,
          ),
        ))
      }

      if (engine === 'http') {
        panel.push(React.createElement('div', { key: 'http', style: styles.card },
          React.createElement('div', { style: styles.title }, '自定义 TTS 服务'),
          React.createElement(Field, { label: '地址' },
            React.createElement('input', {
              style: styles.input,
              value: current.httpEndpoint ?? '',
              placeholder: 'http://127.0.0.1:8848/tts',
              onChange: (event) => setField('httpEndpoint', event.target.value),
            }),
          ),
          React.createElement('div', { style: styles.hint }, 'POST JSON {text, voice, rate, pitch, styleHint}；返回音频字节、audio_base64 或 {path} 都行。'),
        ))
      }

      panel.push(React.createElement('div', { key: 'params', style: styles.card },
        React.createElement('div', { style: styles.title }, '语速与音量'),
        React.createElement(Field, { label: '语速' },
          React.createElement('input', { type: 'range', min: -50, max: 100, step: 1, style: styles.slider, value: Number(current.rate) || 0, onChange: (event) => setField('rate', Number(event.target.value)) }),
          React.createElement('span', { style: styles.value }, `${Number(current.rate) >= 0 ? '+' : ''}${Number(current.rate) || 0}%`),
        ),
        engine === 'edge'
          ? React.createElement(Field, { label: '音调' },
            React.createElement('input', { type: 'range', min: -50, max: 50, step: 1, style: styles.slider, value: Number(current.pitch) || 0, onChange: (event) => setField('pitch', Number(event.target.value)) }),
            React.createElement('span', { style: styles.value }, `${Number(current.pitch) >= 0 ? '+' : ''}${Number(current.pitch) || 0}Hz`),
          )
          : null,
        React.createElement(Field, { label: '音量' },
          React.createElement('input', { type: 'range', min: -50, max: 100, step: 1, style: styles.slider, value: Number(current.volume) || 0, onChange: (event) => setField('volume', Number(event.target.value)) }),
          React.createElement('span', { style: styles.value }, `${Number(current.volume) >= 0 ? '+' : ''}${Number(current.volume) || 0}%`),
        ),
        engine === 'http'
          ? React.createElement(Field, { label: '风格提示' },
            React.createElement('input', {
              style: styles.input,
              value: current.styleHint ?? '',
              placeholder: '自然语言风格，交给自建服务处理',
              onChange: (event) => setField('styleHint', event.target.value),
            }),
          )
          : null,
      ))

      panel.push(React.createElement('div', { key: 'preview', style: styles.card },
        React.createElement('div', { style: styles.title }, '试听'),
        React.createElement('div', { style: styles.row },
          React.createElement('input', {
            style: styles.input,
            value: previewText,
            placeholder: data.config.previewText || '输入一句想听的话',
            onChange: (event) => setPreviewText(event.target.value),
          }),
          React.createElement('button', { style: styles.buttonPrimary, disabled: busy === 'preview', onClick: preview },
            busy === 'preview' ? (isCosy ? '推理中（首次较慢）…' : '合成中…') : '试听'),
        ),
        audio
          ? React.createElement('div', { style: styles.col },
            React.createElement('audio', { ref: audioRef, src: audio.src, controls: true, style: { width: '100%' } }),
            React.createElement('div', { style: styles.hint }, `${audio.name} · ${audio.seconds.toFixed(2)}s · ${audio.text}`),
          )
          : null,
      ))

      return React.createElement('div', { style: styles.page },
        React.createElement('div', { style: styles.card },
          React.createElement('div', { style: styles.row },
            React.createElement('div', { style: styles.title }, '🎙 视频配音'),
            React.createElement('span', { style: styles.badge }, engines.find((item) => item.id === engine)?.name || engine),
          ),
          React.createElement('div', { style: styles.hint }, '只作用于视频旁白（宣传片 / 产品片 / 讲解视频）；日常对话不会自动朗读，也不影响聊天。'),
          React.createElement(Field, { label: '引擎' },
            React.createElement(Toggle, {
              value: engine,
              onChange: (value) => setField('engine', value),
              options: engines.map((item) => ({ id: item.id, name: item.name, note: item.note })),
            }),
          ),
          React.createElement('div', { style: styles.hint }, engines.find((item) => item.id === engine)?.note || ''),
        ),
        ...panel,
        React.createElement('div', { style: styles.row },
          React.createElement('button', { style: styles.buttonPrimary, disabled: busy === 'save', onClick: save }, busy === 'save' ? '保存中…' : '保存'),
          React.createElement('button', { style: styles.button, onClick: () => { setDraft({ ...data.config }); setMessage(null) } }, '还原'),
          message ? React.createElement('span', { style: message.kind === 'error' ? styles.error : styles.ok }, message.text) : null,
        ),
        React.createElement('div', { style: styles.card },
          React.createElement('div', { style: styles.title }, '运行环境'),
          React.createElement('div', { style: styles.hint }, `Python（edge）：${env.python || '❌ 未找到带 edge-tts 的解释器'}`),
          React.createElement('div', { style: styles.hint }, `ffmpeg：${env.ffmpeg || '未找到（CosyVoice 的 wav 无法转 mp3）'}`),
          React.createElement('div', { style: styles.hint }, `ffprobe：${env.ffprobe || '未找到（时长按码率估算）'}`),
          React.createElement('div', { style: styles.hint }, `默认输出目录：${env.outDir || '—'}`),
          React.createElement('div', { style: styles.hint }, `参考音频目录：${data.refsDir || '—'}`),
          isCosy
            ? React.createElement('div', { style: styles.col },
              React.createElement(Field, { label: '模型目录' },
                React.createElement('input', { style: styles.input, value: current.cosyvoiceModelDir ?? '', placeholder: 'D:/models/Fun-CosyVoice3-0.5B-2512', onChange: (event) => setField('cosyvoiceModelDir', event.target.value) }),
              ),
              React.createElement(Field, { label: '仓库路径' },
                React.createElement('input', { style: styles.input, value: current.cosyvoiceRepo ?? '', placeholder: 'E:/.../engine/CosyVoice', onChange: (event) => setField('cosyvoiceRepo', event.target.value) }),
              ),
              React.createElement(Field, { label: '服务地址' },
                React.createElement('input', { style: styles.input, value: current.cosyvoiceUrl ?? '', onChange: (event) => setField('cosyvoiceUrl', event.target.value) }),
              ),
            )
            : null,
        ),
      )
    }

    return {
      name: 'voice-client',
      inject: ['remote', 'slots', 'connection'],
      async apply(ctx) {
        let voiceRemote
        let unregister
        const store = createVoiceStore(() => voiceRemote)
        const report = (error) => {
          const message = String(error && error.message ? error.message : error)
          store.fail(`Remote 挂载失败：${message}`)
          console.error('[dsh-voice] Remote 挂载失败:', message, error)
          return new Error(`VOICE_MOUNT_FAILED: ${message}`)
        }
        try {
          const disposeRemote = await ctx.remote.$mount(VOICE_REMOTE)
          const ui = ctx.inject(['remote.videoVoice', 'slots'], (child) => {
            const remote = child.remote?.videoVoice
            if (remote === undefined) {
              throw new Error('the videoVoice Remote namespace did not resolve after mount')
            }
            voiceRemote = remote
            unregister = child.slots.inject('settings.section', () =>
              child.slots.register(
                { name: 'settings.section', id: 'dsh-voice', priority: 90, label: '视频配音' },
                () => React.createElement(VoiceSection, { store }),
              ),
            )
            void store.load()
          })
          try {
            await ui
          } catch (error) {
            await ui.dispose()
            await disposeRemote()
            throw error
          }
          return async () => {
            if (typeof unregister === 'function') unregister()
            await ui.dispose()
            await disposeRemote()
          }
        } catch (error) {
          throw report(error)
        }
      },
    }
  },
})