import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import './App.css'
import {
  createStudents,
  findDuplicates,
  parseNames,
  pickRandom,
  prepareRosterForPick,
  requestRosterClear,
  type Student,
} from './picker'
import { PRODUCT_BRAND } from './brand'
import { getProductMarkUrl } from './brandAssets'
import { createImportConfirmation, previewRosterImport, serializeRoster } from './rosterTransfer'
import { getRosterFilePort } from './platform/rosterFiles'
import { createAutosaveCoordinator } from './autosaveCoordinator'
import {
  getRosterPersistenceView,
  persistRoster,
  type RosterPersistenceStatus,
} from './rosterStorage'
import { getRosterSaveNotice } from './rosterSaveNotice'

const STORAGE_KEY = 'classroom-picker-names'
const SAMPLE_SHOWN_KEY = 'classroom-picker-sample-shown'

const DEFAULT_NAMES: string[] = [
  '张三', '李四', '王五', '赵六', '孙七',
  '周杰伦', '刘德华', '张学友', '郭富城', '黎明',
  '李白', '杜甫', '白居易', '苏轼', '辛弃疾',
  '鲁迅', '老舍', '巴金', '茅盾', '钱钟书',
  '杨绛', '林徽因', '张爱玲', '冰心', '萧红',
]

function loadNames(): string[] {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (!saved) return DEFAULT_NAMES
    const parsed = JSON.parse(saved)
    return Array.isArray(parsed) ? parsed.filter((n) => typeof n === 'string') : DEFAULT_NAMES
  } catch {
    return DEFAULT_NAMES
  }
}

function hasShownSample(): boolean {
  try {
    return localStorage.getItem(SAMPLE_SHOWN_KEY) === '1'
  } catch {
    return false
  }
}

function markSampleShown() {
  try {
    localStorage.setItem(SAMPLE_SHOWN_KEY, '1')
  } catch { /* ignore */ }
}

// ========================
// Web Audio 音效
// ========================
let audioCtx: AudioContext | null = null

function getAudioCtx(): AudioContext {
  if (!audioCtx) {
    audioCtx = new AudioContext()
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume()
  }
  return audioCtx
}

function playTick() {
  try {
    const ctx = getAudioCtx()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.type = 'square'
    osc.frequency.value = 600 + Math.random() * 400
    gain.gain.setValueAtTime(0.08, ctx.currentTime)
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.04)
    osc.start(ctx.currentTime)
    osc.stop(ctx.currentTime + 0.04)
  } catch { /* ignore */ }
}

function playReveal() {
  try {
    const ctx = getAudioCtx()
    const now = ctx.currentTime
    ;[523, 659, 784, 1047].forEach((freq, i) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.connect(gain)
      gain.connect(ctx.destination)
      osc.type = 'sine'
      osc.frequency.value = freq
      gain.gain.setValueAtTime(0.25, now + i * 0.12)
      gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.12 + 0.4)
      osc.start(now + i * 0.12)
      osc.stop(now + i * 0.12 + 0.4)
    })
  } catch { /* ignore */ }
}

function App() {
  const initialNames = loadNames()
  const [names, setNames] = useState<string[]>(initialNames)
  const [inputText, setInputText] = useState(() => initialNames.join('\n'))
  const [pickedIds, setPickedIds] = useState<string[]>([])
  const [currentPick, setCurrentPick] = useState<Student[] | null>(null)
  const [isRolling, setIsRolling] = useState(false)
  const [pickCount, setPickCount] = useState(1)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [showControls, setShowControls] = useState(true)
  const [toast, setToast] = useState<string | null>(null)
  const [sampleShown, setSampleShown] = useState(() => hasShownSample())
  const [persistenceStatus, setPersistenceStatus] = useState<RosterPersistenceStatus>('pending')

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const controlsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const isRollingRef = useRef(isRolling)
  const namesRef = useRef(names)
  namesRef.current = names
  isRollingRef.current = isRolling

  const students = useMemo(() => createStudents(names), [names])
  const previewStudents = useMemo(() => createStudents(parseNames(inputText)), [inputText])
  const duplicateNames = useMemo(() => findDuplicates(previewStudents), [previewStudents])
  const pickedIdSet = useMemo(() => new Set(pickedIds), [pickedIds])
  const studentsById = useMemo(
    () => new Map(students.map((student) => [student.id, student])),
    [students],
  )
  const pickedStudents = pickedIds.flatMap((id) => {
    const student = studentsById.get(id)
    return student ? [student] : []
  })
  const rosterFiles = useMemo(() => getRosterFilePort(), [])
  const autoSave = useMemo(() => createAutosaveCoordinator(800), [])
  const replaceNames = useCallback((nextNames: string[]) => {
    setPersistenceStatus('pending')
    setNames(nextNames)
  }, [])

  // 持久化 names 到 localStorage
  useEffect(() => {
    try {
      setPersistenceStatus(persistRoster(localStorage, STORAGE_KEY, names))
    } catch {
      setPersistenceStatus('failed')
    }
  }, [names])

  // 名单文本框变化 → 延迟自动保存
  useEffect(() => {
    autoSave.schedule(() => {
      if (isRollingRef.current) return
      const parsed = parseNames(inputText)
      const current = namesRef.current
      if (JSON.stringify(parsed) !== JSON.stringify(current)) {
        replaceNames(parsed)
        setPickedIds([])
        setCurrentPick(null)
      }
    })
  }, [autoSave, inputText, replaceNames])

  // 清理定时器
  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current)
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
      if (controlsTimerRef.current) clearTimeout(controlsTimerRef.current)
      autoSave.discardPending()
    }
  }, [autoSave])

  // 监听全屏变化
  useEffect(() => {
    const handler = () => {
      setIsFullscreen(!!document.fullscreenElement)
    }
    document.addEventListener('fullscreenchange', handler)
    return () => document.removeEventListener('fullscreenchange', handler)
  }, [])

  // Toast 自动消失
  const showToast = useCallback((msg: string) => {
    setToast(msg)
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => setToast(null), 2000)
  }, [])

  // 全屏时控件自动隐藏逻辑
  useEffect(() => {
    if (!isFullscreen) return

    const scheduleHide = () => {
      if (controlsTimerRef.current) clearTimeout(controlsTimerRef.current)
      controlsTimerRef.current = setTimeout(() => setShowControls(false), 3000)
    }

    const handleMouseMove = () => {
      setShowControls(true)
      scheduleHide()
    }

    setShowControls(true)
    scheduleHide()
    window.addEventListener('mousemove', handleMouseMove)
    return () => {
      window.removeEventListener('mousemove', handleMouseMove)
      if (controlsTimerRef.current) clearTimeout(controlsTimerRef.current)
    }
  }, [isFullscreen])

  // 剩余可抽学生
  const available = students.filter((student) => !pickedIdSet.has(student.id))

  // 随机点名（支持多人）
  const handlePick = useCallback(() => {
    if (isRolling) return

    autoSave.discardPending()

    const prepared = prepareRosterForPick(inputText, namesRef.current, pickedIds)
    const preparedPickedIds = new Set(prepared.pickedIds)
    const pool = prepared.students.filter((student) => !preparedPickedIds.has(student.id))
    if (pool.length === 0) return

    if (prepared.changed) {
      replaceNames(prepared.names)
      setPickedIds([])
      setCurrentPick(null)
    }

    const n = Math.min(pickCount, pool.length)

    isRollingRef.current = true
    setIsRolling(true)
    setCurrentPick(null)

    const totalRolls = 30
    let count = 0

    if (timerRef.current) clearInterval(timerRef.current)

    timerRef.current = setInterval(() => {
      const rollingNames = pickRandom(pool, n)
      setCurrentPick(rollingNames)
      playTick()
      count++

      if (count >= totalRolls) {
        if (timerRef.current) clearInterval(timerRef.current)
        const finalNames = pickRandom(pool, n)
        setCurrentPick(finalNames)
        setPickedIds((prev) => [...prev, ...finalNames.map((student) => student.id)])
        isRollingRef.current = false
        setIsRolling(false)
        playReveal()
      }
    }, 60)
  }, [autoSave, inputText, isRolling, pickCount, pickedIds, replaceNames])

  // 重置本轮
  const handleResetRound = useCallback(() => {
    if (isRolling) return
    if (timerRef.current) clearInterval(timerRef.current)
    setPickedIds([])
    setCurrentPick(null)
  }, [isRolling])

  // 清空名单
  const handleClearAll = useCallback(() => {
    if (isRolling) return
    if (!requestRosterClear((message) => window.confirm(message))) return
    if (timerRef.current) clearInterval(timerRef.current)
    replaceNames([])
    setPickedIds([])
    setCurrentPick(null)
    setInputText('')
  }, [isRolling, replaceNames])

  // 加载示例名单
  const handleLoadSample = useCallback(() => {
    if (isRolling) return
    setInputText(DEFAULT_NAMES.join('\n'))
    markSampleShown()
    setSampleShown(true)
  }, [isRolling])

  // 导出当前名单
  const handleExportRoster = useCallback(async () => {
    if (isRolling) return

    if (namesRef.current.length === 0) {
      showToast('当前没有可导出的名单')
      return
    }

    try {
      const result = await rosterFiles.saveText(
        '乐可点名-名单.txt',
        serializeRoster(namesRef.current),
      )
      const notice = getRosterSaveNotice(result)
      if (notice) showToast(notice)
    } catch {
      showToast('❌ 名单导出失败')
    }
  }, [isRolling, rosterFiles, showToast])

  // 导入名单，确认后才替换当前状态
  const handleImportRoster = useCallback(async () => {
    if (isRolling) return

    const importTransaction = autoSave.suspend()
    let importCommitted = false

    try {
      const selection = await rosterFiles.openText()
      if (selection.status === 'cancelled') return
      if (isRollingRef.current) return

      const preview = previewRosterImport(selection.text)
      if (preview.validCount === 0) {
        showToast('导入失败：名单中没有有效姓名')
        return
      }

      if (!window.confirm(createImportConfirmation(preview))) return

      if (!autoSave.complete(importTransaction)) return
      importCommitted = true
      setInputText(preview.names.join('\n'))
      replaceNames(preview.names)
      setPickedIds([])
      setCurrentPick(null)
      showToast(`✅ 已导入 ${preview.validCount} 人`)
    } catch {
      showToast('❌ 名单导入失败')
    } finally {
      if (!importCommitted) autoSave.resume(importTransaction)
    }
  }, [autoSave, isRolling, replaceNames, rosterFiles, showToast])

  // 全屏切换
  const handleToggleFullscreen = useCallback(async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen()
      } else {
        await document.documentElement.requestFullscreen()
      }
    } catch { /* ignore */ }
  }, [])

  // ========================
  // 键盘快捷键
  // ========================
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'TEXTAREA' || tag === 'INPUT') return

      switch (e.code) {
        case 'Space':
          e.preventDefault()
          if (!isRolling) {
            handlePick()
          }
          break
        case 'KeyR':
          e.preventDefault()
          handleResetRound()
          break
        case 'KeyF':
          e.preventDefault()
          handleToggleFullscreen()
          break
        case 'Digit1': case 'Digit2': case 'Digit3':
        case 'Digit4': case 'Digit5':
          e.preventDefault()
          setPickCount(parseInt(e.code.replace('Digit', ''), 10))
          break
      }
    }

    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [isRolling, handlePick, handleResetRound, handleToggleFullscreen])

  const allPicked = students.length > 0 && available.length === 0
  const showSampleBtn = !sampleShown && names.length === 0
  const persistenceView = getRosterPersistenceView(persistenceStatus, names.length > 0)

  // 全屏时控件是否可见
  const ctrlHidden = isFullscreen && !showControls ? 'hidden' : ''

  return (
    <div className="app">
      {/* Header — 全屏时隐藏 */}
      {!isFullscreen && (
        <header className="app-header">
          <div className="brand-lockup">
            <img
              className="product-mark"
              src={getProductMarkUrl(import.meta.env.BASE_URL)}
              alt=""
              aria-hidden="true"
            />
            <div>
              <h1>{PRODUCT_BRAND.name}</h1>
              <p>{PRODUCT_BRAND.subtitle}</p>
            </div>
          </div>
        </header>
      )}

      <main className={`app-main ${isFullscreen ? 'fullscreen' : ''}`}>
        {/* 点名展示区 */}
        <section className="pick-section">
          {/* 全屏顶栏 */}
          {isFullscreen && (
            <div className={`fullscreen-bar ${ctrlHidden}`}>
              <span className="fullscreen-title">{PRODUCT_BRAND.name}</span>
              <button className="btn btn-xs" onClick={handleToggleFullscreen}>
                ✕ 退出全屏
              </button>
            </div>
          )}

          {/* 名字显示区 */}
          <div className={`pick-display ${isRolling ? 'rolling' : ''} ${currentPick ? 'has-result' : ''}`}>
            {currentPick && currentPick.length > 0 ? (
              <div className="pick-names">
                {currentPick.map((student) => (
                  <span key={student.id} className="pick-name">{student.displayName}</span>
                ))}
              </div>
            ) : allPicked ? (
              <span className="pick-placeholder done">本轮已全部点完 🎉</span>
            ) : names.length === 0 ? (
              <span className="pick-placeholder">请先添加学生名单</span>
            ) : (
              <span className="pick-placeholder">
                按 <kbd>空格键</kbd> 或点击下方按钮开始点名
              </span>
            )}
          </div>

          {/* 点名按钮 + 人数选择 */}
          <div className={`pick-controls ${ctrlHidden}`}>
            <div className="count-selector">
              <span className="count-label">每次抽</span>
              <div className="count-buttons">
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    className={`btn-count ${pickCount === n ? 'active' : ''}`}
                    onClick={() => setPickCount(n)}
                    disabled={isRolling}
                  >
                    {n}
                  </button>
                ))}
              </div>
              <span className="count-label">人</span>
            </div>

            <button
              className="btn btn-pick"
              onClick={handlePick}
              disabled={isRolling || previewStudents.length === 0}
            >
              {isRolling ? '抽取中...' : allPicked ? '本轮已完成' : '开 始 点 名'}
            </button>
          </div>

          {/* 状态信息 */}
          <div className={`status-bar ${ctrlHidden}`}>
            <span className="status-item">
              共 <strong>{students.length}</strong> 人
            </span>
            <span className="status-divider">|</span>
            <span className="status-item">
              已抽 <strong>{pickedIds.length}</strong> 人
            </span>
            <span className="status-divider">|</span>
            <span className="status-item">
              剩余 <strong>{available.length}</strong> 人
            </span>
          </div>

          {/* 快捷键提示 */}
          <div className={`shortcut-hints ${ctrlHidden}`}>
            <span><kbd>空格</kbd> 点名</span>
            <span><kbd>R</kbd> 重置本轮</span>
            <span><kbd>F</kbd> 全屏</span>
            <span><kbd>1-5</kbd> 选人数</span>
          </div>

          {/* 已抽中学生 */}
          {pickedStudents.length > 0 && (
            <div className={`picked-list ${ctrlHidden}`}>
              <div className="picked-label">已抽中：</div>
              <div className="picked-chips">
                {pickedStudents.map((student) => (
                  <span key={student.id} className="chip">
                    {student.displayName}
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* 操作按钮 */}
          <div className={`action-buttons ${ctrlHidden}`}>
            <button
              className="btn btn-secondary"
              onClick={handleResetRound}
              disabled={isRolling || pickedIds.length === 0}
            >
              🔄 重置本轮
            </button>
            <button
              className="btn btn-danger"
              onClick={handleClearAll}
              disabled={isRolling || names.length === 0}
            >
              🗑️ 清空名单
            </button>
            <button
              className="btn btn-fullscreen"
              onClick={handleToggleFullscreen}
            >
              {isFullscreen ? '⊠ 退出全屏' : '⛶ 全屏'}
            </button>
          </div>
        </section>

        {/* 名单管理区 — 全屏时隐藏 */}
        {!isFullscreen && (
          <section className="names-section">
            <h2>📋 名单管理</h2>
            <p className="hint">每行输入一个姓名，支持粘贴整段名单（自动保存）</p>
            <textarea
              className="names-input"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              placeholder={'张三\n李四\n王五\n赵六\n...'}
              rows={18}
              spellCheck={false}
              disabled={isRolling}
            />
            {duplicateNames.length > 0 && (
              <p className="duplicate-warning">
                发现重名：{duplicateNames.map(({ name, count }) => `${name} × ${count}`).join('、')}。
                系统会按名单顺序自动编号；建议补充学号、组别或昵称以便区分。
              </p>
            )}
            {persistenceView.showWarning && (
              <p className="persistence-warning" role="alert">
                ⚠️ 名单可能未保存到当前浏览器，请立即导出名单备份。
              </p>
            )}
            <div className="names-actions">
              <button
                className="btn btn-secondary"
                onClick={handleImportRoster}
                disabled={isRolling}
              >
                📥 导入名单
              </button>
              <button
                className="btn btn-secondary"
                onClick={handleExportRoster}
                disabled={isRolling}
              >
                📤 导出名单
              </button>
              {showSampleBtn && (
                <button
                  className="btn btn-sample"
                  onClick={handleLoadSample}
                  disabled={isRolling}
                >
                  📥 加载示例名单
                </button>
              )}
              <span className="save-hint">
                {persistenceView.showSavedHint ? `当前 ${names.length} 人（已自动保存）` : ''}
              </span>
            </div>
          </section>
        )}

        {/* 右下角 Toast 提示 */}
        {toast && <div className="toast" role="status" aria-live="polite">{toast}</div>}
      </main>

      {!isFullscreen && (
        <footer className="app-footer">
          <a href={PRODUCT_BRAND.website} target="_blank" rel="noreferrer">
            {PRODUCT_BRAND.endorsement}
          </a>
        </footer>
      )}
    </div>
  )
}

export default App
