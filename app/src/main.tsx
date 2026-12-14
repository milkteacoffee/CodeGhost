import { StrictMode, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { FunctionHelp } from './components/FunctionHelp'
import './design.css'
import './globals.css'
import { initializeExecutionLogging, recordExecutionLog } from './api/executionLog'

if (new URLSearchParams(location.search).get('companion') !== 'desktop') initializeExecutionLogging()

const root = document.getElementById('root')!
let mounted = false
function showBootFailure() {
  if (mounted) return
  recordExecutionLog({ category: 'runtime', phase: 'failure', operation: 'boot_failure', errorCode: 'runtime' })
  const status = document.getElementById('boot-status')
  if (!status) return
  status.textContent = '工作台启动失败，请重试；如仍失败，请保留当前程序并反馈。'
  if (document.getElementById('boot-retry')) return
  const retry = document.createElement('button')
  retry.id = 'boot-retry'
  retry.type = 'button'
  retry.textContent = '重新加载'
  retry.onclick = () => window.location.reload()
  status.after(retry)
}
const timer = window.setTimeout(showBootFailure, 15000)
window.addEventListener('error', showBootFailure)
function BootReady() {
  useEffect(() => {
    mounted = true
    recordExecutionLog({ category: 'app', phase: 'success', operation: 'ready' })
    window.clearTimeout(timer)
    window.removeEventListener('error', showBootFailure)
  }, [])
  return null
}
/** 首屏最多等多久原生存储。超时就先渲染界面，读取在后台继续。 */
const HYDRATE_TIMEOUT_MS = 3000
/**
 * 给任意 Promise 套一个超时。
 *
 * 存在的理由：`hydratePersistentKv` 会调用 Windows 凭据管理器读取旧密钥，
 * 那一步在某些机器上会长时间不返回（凭据库被锁、弹出系统提示等）。
 * 它过去被 `await` 在渲染之前，于是启动画面就一直停在那里——用户看到的是
 * 「正在启动工作台…」永久卡住，而不是一个能用的界面。首屏不能被磁盘或
 * 系统凭据库拖住：宁可先用旧配置把界面渲染出来，也不要让用户对着占位符等。
 */
function withTimeout<T>(task: Promise<T>, ms: number): Promise<T | 'timeout'> {
  return new Promise(resolve => {
    const id = window.setTimeout(() => resolve('timeout'), ms)
    task.then(
      value => { window.clearTimeout(id); resolve(value) },
      () => { window.clearTimeout(id); resolve('timeout') },
    )
  })
}
// 捕获模块加载/初始化错误；React ErrorBoundary 无法捕获静态 import 阶段错误。
async function boot() {
  const { hydratePersistentKv } = await import('./api/persistentKv.ts')
  // 不 await：让存储读取与首次渲染并行。读取失败或超时都不阻断启动，
  // 由 persistenceIssues() 在界面上如实提示，而不是静默吞掉。
  const hydration = hydratePersistentKv().catch(() => undefined)
  const companion = new URLSearchParams(location.search).get('companion') === 'desktop'
  if (companion) {
    document.documentElement.dataset.desktopPet = 'true'
    const { default: DesktopCompanion } = await import('./components/DesktopCompanion.tsx')
    createRoot(root).render(<StrictMode><DesktopCompanion /><FunctionHelp /><BootReady /></StrictMode>)
    return
  }
  const { default: App } = await import('./App.tsx')
  createRoot(root).render(<StrictMode><App /><FunctionHelp /><BootReady /></StrictMode>)
  // 渲染已经发生，这里只是决定是否继续等它；超时不再影响用户看到界面。
  await withTimeout(hydration, HYDRATE_TIMEOUT_MS)
}
void boot().catch(showBootFailure)
