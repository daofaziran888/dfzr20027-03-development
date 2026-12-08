/**
 * main.js 加载冒烟测试：用最小 DOM/浏览器 API 桩验证模块顶层初始化、
 * 种子播种、绕行卡渲染与表单保存的真实执行路径。
 */
import { describe, expect, it, beforeEach } from 'vitest'

function makeElement(tag: string) {
  const node: any = {
    tag,
    children: [] as any[],
    style: {},
    value: '',
    textContent: '',
    innerHTML: '',
    disabled: false,
    className: '',
    classList: {
      toggle() {},
      add() {},
      remove() {},
    },
    _listeners: {} as Record<string, Function>,
    append(...kids: any[]) {
      this.children.push(...kids)
    },
    appendChild(kid: any) {
      this.children.push(kid)
    },
    replaceChildren(...kids: any[]) {
      this.children = [...kids]
    },
    addEventListener(event: string, fn: Function) {
      this._listeners[event] = fn
    },
    setAttribute() {},
    removeAttribute() {},
    scrollIntoView() {},
    focus() {},
    click() {},
    reset() {},
    querySelector() {
      return null
    },
  }
  return node
}

function installDom() {
  const ids = new Map<string, any>()
  const get = (id: string) => {
    if (!ids.has(id)) ids.set(id, makeElement('div'))
    return ids.get(id)
  }
  const storageMap = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    writable: true,
    value: {
      getItem: (k: string) => (storageMap.has(k) ? storageMap.get(k)! : null),
      setItem: (k: string, v: string) => void storageMap.set(k, v),
      removeItem: (k: string) => void storageMap.delete(k),
      clear: () => storageMap.clear(),
    },
  })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: {
      getElementById: get,
      createElement: (tag: string) => makeElement(tag),
    },
  })
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: { addEventListener() {}, confirm: () => false },
  })
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    writable: true,
    value: {},
  })
  Object.defineProperty(globalThis, 'URL', {
    configurable: true,
    writable: true,
    value: {
      createObjectURL: () => 'blob:mock',
      revokeObjectURL() {},
    },
  })
  Object.defineProperty(globalThis, 'Blob', {
    configurable: true,
    writable: true,
    value: class {
      constructor(public parts: any[], public opts: any) {}
    },
  })
  Object.defineProperty(globalThis, 'Option', {
    configurable: true,
    writable: true,
    value: class {
      constructor(
        public text: string,
        public value: string,
      ) {}
    },
  })

  // 内存 IndexedDB，支持 main.js 用到的 open/transaction/objectStore/getAll/put/clear。
  const tables = new Map<string, Map<string, any>>()
  const idb: any = {
    open() {
      const req: any = {
        onupgradeneeded: null as any,
        onsuccess: null as any,
        onerror: null as any,
        result: null as any,
        error: null,
      }
      queueMicrotask(() => {
        const db: any = {
          createObjectStore(name: string) {
            if (!tables.has(name)) tables.set(name, new Map())
            return { name }
          },
          transaction() {
            const tx: any = {
              oncomplete: null as any,
              onabort: null as any,
              error: null,
              objectStore(name: string) {
                if (!tables.has(name)) tables.set(name, new Map())
                const table = tables.get(name)!
                return {
                  put(row: any) {
                    table.set(row.id, row)
                    queueMicrotask(() => tx.oncomplete?.())
                  },
                  getAll() {
                    const r: any = {
                      onsuccess: null as any,
                      onerror: null as any,
                      result: [...table.values()],
                    }
                    queueMicrotask(() => r.onsuccess?.())
                    return r
                  },
                  clear() {
                    table.clear()
                    queueMicrotask(() => tx.oncomplete?.())
                  },
                }
              },
            }
            return tx
          },
        }
        req.result = db
        req.onupgradeneeded?.()
        req.onsuccess?.()
      })
      return req
    },
  }
  Object.defineProperty(globalThis, 'indexedDB', {
    configurable: true,
    writable: true,
    value: idb,
  })
  return { get, storageMap }
}

describe('main.js 模块加载冒烟', () => {
  beforeEach(() => {
    // 模块在同一 worker 内有缓存，每个用例用动态 import 并清桩重置。
  })

  it('首次加载完成种子播种并渲染出可领取的绕行卡', async () => {
    const dom = installDom()
    const main = await import('../public/desk/main.js?smoke=1')
    // 等待 ensureSeeded -> refresh -> renderAll 的微任务链完成。
    await new Promise((resolve) => setTimeout(resolve, 0))

    const routeView = dom.get('route-view')
    const text = JSON.stringify(routeView.children, null, 0)
    expect(text).toContain('封堤绕行卡')
    expect(text).toContain('领取这张绕行卡')
    expect(text).toContain('封路停用')
    // 本机日志区域应出现两条种子到访。
    const items = dom.get('items')
    const logText = JSON.stringify(items.children)
    expect(logText).toContain('P01 南坡一号点')
    expect(logText).toContain('P02 南坡二号点')
    // 站点下拉在未领卡时禁用。
    expect(dom.get('stop-select').disabled).toBe(true)
    expect(main).toBeTruthy()
  })

  // 深度优先找出第一个文本命中的节点。
  function findByText(node: any, text: string): any | null {
    if (node.textContent === text) return node
    for (const child of node.children || []) {
      const hit = findByText(child, text)
      if (hit) return hit
    }
    return null
  }

  it('领取绕行卡后保存 P01 补查，站状态变为已到站且日志带归属', async () => {
    const dom = installDom()
    await import('../public/desk/main.js?smoke=2')
    await new Promise((resolve) => setTimeout(resolve, 0))

    // 点击「领取这张绕行卡」（action 包装会先 preventDefault）。
    const claim = findByText(dom.get('route-view'), '领取这张绕行卡')
    expect(claim).toBeTruthy()
    await claim._listeners.click({ preventDefault() {} })

    // 领卡后：三分类渲染齐全，P01 标「需补查」、P02 标「交回记录」。
    const routeText = JSON.stringify(dom.get('route-view').children)
    expect(routeText).toContain('需补查')
    expect(routeText).toContain('交回记录')
    expect(routeText).toContain('本班要走')
    expect(dom.get('stop-select').disabled).toBe(false)

    // 模拟在表单选中 P01 并提交一次现场观察。
    const select = dom.get('stop-select')
    select.value = 'P01'
    await select._listeners.change({ target: select })
    dom.get('site').value = 'P01 南坡一号点'
    dom.get('note').value = '堤顶便道补查，未见渗漏'
    await dom.get('form')._listeners.submit({ preventDefault() {} })

    // P01 站关闭为「已到站」，且本机日志中的新行归属绕行卡。
    const after = JSON.stringify(dom.get('route-view').children)
    expect(after).toContain('已到站')
    const log = JSON.stringify(dom.get('items').children)
    expect(log).toContain('CARD-DETOUR-07')
    expect(log).toContain('签收未回')

    // P02 仍是「交回记录」入口，没有被重复到访污染。
    expect(after).toContain('交回 P02 记录')
  })
})
