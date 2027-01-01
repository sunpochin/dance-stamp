/* 檔案用途：靜態驗證 web/index.html 與 web/style.css 的 data-deferred 隱藏契約及 #compare fieldset 禁用邊界。所在層：靜態介面合約測試。主要關聯：web/index.html、web/style.css、docs/agents/ui-review.md、docs/agents/code-conventions.md、#355。 */
import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

interface AncestorSnapshot {
  tag: string
  id: string
  hasDataDeferred: boolean
  dataDeferredValue: string | null
}

interface ParsedElement {
  tag: string
  id: string
  attrs: Map<string, string>
  ancestors: AncestorSnapshot[]
}

const VOID_TAGS = new Set([
  'area', 'base', 'basefont', 'bgsound', 'br', 'col', 'embed', 'frame',
  'hr', 'img', 'input', 'keygen', 'link', 'meta', 'param', 'source', 'track', 'wbr',
])

const RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title'])

function findCommentEnd(html: string, afterOpener: number): number {
  if (html[afterOpener] === '>') return afterOpener + 1
  if (html.startsWith('->', afterOpener)) return afterOpener + 2
  const normalEnd = html.indexOf('-->', afterOpener)
  const bangEnd = html.indexOf('--!>', afterOpener)
  if (normalEnd === -1 && bangEnd === -1) return html.length
  if (bangEnd !== -1 && (normalEnd === -1 || bangEnd < normalEnd)) return bangEnd + 4
  return normalEnd + 3
}

function scanTagAttributes(
  html: string,
  startPos: number,
): { attrs: Map<string, string>; nextPos: number; selfClosing: boolean } {
  const attrs = new Map<string, string>()
  const len = html.length
  let pos = startPos
  let selfClosing = false

  // 使用逐字元掃描屬性，確保換行、引號內 '>' 與任意屬性順序都能穩定解析。
  while (pos < len) {
    while (pos < len && /[\t\n\f\r ]/.test(html[pos])) pos++
    if (pos >= len) break
    if (html[pos] === '>') {
      pos++
      break
    }
    if (html[pos] === '/' && html[pos + 1] === '>') {
      selfClosing = true
      pos += 2
      break
    }
    if (html[pos] === '/') {
      pos++
      continue
    }
    const nameStart = pos
    if (html[pos] === '=') pos++
    while (pos < len && !/[\t\n\f\r =/>]/.test(html[pos])) pos++
    const rawName = html.slice(nameStart, pos).toLowerCase()
    while (pos < len && /[\t\n\f\r ]/.test(html[pos])) pos++
    let rawValue = ''
    if (pos < len && html[pos] === '=') {
      pos++
      while (pos < len && /[\t\n\f\r ]/.test(html[pos])) pos++
      if (pos < len && (html[pos] === '"' || html[pos] === "'")) {
        const quote = html[pos++]
        const valStart = pos
        while (pos < len && html[pos] !== quote) pos++
        rawValue = html.slice(valStart, pos)
        if (pos < len && html[pos] === quote) pos++
      } else {
        const valStart = pos
        while (pos < len && !/[\t\n\f\r >]/.test(html[pos])) pos++
        rawValue = html.slice(valStart, pos)
      }
    }
    if (rawName && !attrs.has(rawName)) attrs.set(rawName, rawValue)
  }

  return { attrs, nextPos: pos, selfClosing }
}

export function parseHtmlElements(html: string): ParsedElement[] {
  const elements: ParsedElement[] = []
  const stack: AncestorSnapshot[] = []
  const len = html.length
  let pos = 0

  while (pos < len) {
    const lt = html.indexOf('<', pos)
    if (lt === -1) break
    if (html.startsWith('<!--', lt)) {
      pos = findCommentEnd(html, lt + 4)
      continue
    }
    if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) {
      const gt = html.indexOf('>', lt + 2)
      pos = gt === -1 ? len : gt + 1
      continue
    }
    if (html[lt + 1] === '/') {
      const closeMatch = /^<\/([a-zA-Z][a-zA-Z0-9:-]*)[^>]*>/.exec(html.slice(lt))
      if (!closeMatch) {
        pos = lt + 1
        continue
      }
      const closeTag = closeMatch[1].toLowerCase()
      // 向上回捲至最接近的同名開啟標籤，避免單一未閉合標籤污染後續祖先判定。
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].tag === closeTag) {
          stack.length = i
          break
        }
      }
      pos = lt + closeMatch[0].length
      continue
    }

    const openMatch = /^<([a-zA-Z][a-zA-Z0-9:-]*)(?=[\t\n\f\r />])/.exec(html.slice(lt))
    if (!openMatch) {
      pos = lt + 1
      continue
    }
    const tag = openMatch[1].toLowerCase()
    const { attrs, nextPos, selfClosing } = scanTagAttributes(html, lt + 1 + openMatch[1].length)
    const id = attrs.get('id') ?? ''
    const hasDataDeferred = attrs.has('data-deferred')
    const dataDeferredValue = hasDataDeferred ? (attrs.get('data-deferred') ?? '') : null
    const inForeign = stack.some(entry => entry.tag === 'svg' || entry.tag === 'math')

    elements.push({
      tag,
      id,
      attrs,
      ancestors: stack.map(entry => ({ ...entry })),
    })

    // HTML5 一般元素不承認 /> 自閉合（僅 svg/math 外來內容或 void tag 除外），避免 <div data-deferred /> 漏追蹤祖先。
    const effectivelySelfClosing = VOID_TAGS.has(tag) || (inForeign && selfClosing)
    if (!effectivelySelfClosing) {
      if (RAW_TEXT_TAGS.has(tag)) {
        const closeRe = new RegExp(`</${tag}(?=[\\t\\n\\f\\r />])[^>]*>`, 'i')
        const closeInRaw = closeRe.exec(html.slice(nextPos))
        pos = closeInRaw ? nextPos + closeInRaw.index + closeInRaw[0].length : len
        continue
      }
      stack.push({ tag, id, hasDataDeferred, dataDeferredValue })
    }
    pos = nextPos
  }

  return elements
}

interface CssRule {
  selector: string
  declarations: string
}

function stripCssComments(css: string): string {
  let out = ''
  let i = 0
  while (i < css.length) {
    const ch = css[i]
    if (ch === '"' || ch === "'") {
      const quote = ch
      out += ch
      i++
      while (i < css.length && css[i] !== quote) {
        if (css[i] === '\\' && i + 1 < css.length) {
          out += css.slice(i, i + 2)
          i += 2
          continue
        }
        out += css[i++]
      }
      if (i < css.length) out += css[i++]
      continue
    }
    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2)
      i = end === -1 ? css.length : end + 2
      continue
    }
    out += ch
    i++
  }
  return out
}

function normalizeCssText(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

export function parseCssRules(css: string): CssRule[] {
  const clean = stripCssComments(css)
  const rules: CssRule[] = []
  let pos = 0

  // 以括號平衡跳過 @media/@supports 等條件區塊，確保後續頂層規則與條件規則不會互相污染。
  while (pos < clean.length) {
    let openBrace = -1
    let scan = pos
    while (scan < clean.length) {
      const ch = clean[scan]
      if (ch === '"' || ch === "'") {
        const quote = ch
        scan++
        while (scan < clean.length && clean[scan] !== quote) {
          if (clean[scan] === '\\') scan++
          scan++
        }
      } else if (ch === '{') {
        openBrace = scan
        break
      }
      scan++
    }
    if (openBrace === -1) break
    const selector = normalizeCssText(clean.slice(pos, openBrace))
    let depth = 1
    let cursor = openBrace + 1
    while (cursor < clean.length && depth > 0) {
      const ch = clean[cursor]
      if (ch === '"' || ch === "'") {
        cursor++
        while (cursor < clean.length && clean[cursor] !== ch) {
          if (clean[cursor] === '\\') cursor++
          cursor++
        }
      } else if (ch === '{') {
        depth++
      } else if (ch === '}') {
        depth--
      }
      cursor++
    }
    const declarations = normalizeCssText(clean.slice(openBrace + 1, cursor - 1))
    if (selector && !selector.startsWith('@')) rules.push({ selector, declarations })
    pos = cursor
  }

  return rules
}

function getLastDisplayDeclaration(declarations: string): string | null {
  let last: string | null = null
  for (const match of declarations.matchAll(/(?:^|;)\s*display\s*:\s*([^;]+)/gi)) {
    last = match[1].trim().toLowerCase()
  }
  return last
}

// 這些控制項必須始終可操作或在兩片載入後立即可用，不可被 [data-deferred] 隱藏或塞進會整組停用的 #compare。
const CRITICAL_VISIBLE_AND_INDEPENDENT_IDS = [
  'stop',
  'pause-comparison',
  'status',
  'open-cloud',
  'update-notice',
  'apply-update',
  'storage-recovery',
  'storage-backup',
  'storage-reopen',
  'controls',
  'select-video',
  'reference-file',
  'reference',
  'select-self-video',
  'self-file',
  'self',
  'reference-seek',
  'self-seek',
  'reference-start',
  'reference-end',
  'self-start',
  'start',
  'end',
  'rate',
  'audio-monitor-section',
  'audio-monitor-controls',
  'monitor-mode',
  'monitor-ref-gain',
  'monitor-self-gain',
  'play',
  'loupe-controls',
  'loupe-full',
  'loupe-footwork',
  'loupe-upper-frame',
  'loupe-zoom',
  'loupe-pan-x',
  'loupe-pan-y',
  'loupe-export',
  'loupe-reset',
  'canvas',
  'adjusted-side-layout',
  'adjusted-side-canvas',
  'adjusted-side-reset',
  'overlay-play',
  'overlay-opacity',
  'overlay-layout',
  'overlay-auto-align',
  'overlay-layout-reset',
  'overlay-canvas',
  'save-result',
  'export-controls',
  'export-layout',
  'export',
  'partial-download',
  'output-download',
  'share',
  'output',
  'contact-sheet-section',
  'contact-sheet-controls',
  'contact-sheet-mode',
  'contact-sheet-layout',
  'contact-sheet-eight',
  'contact-sheet-export',
  'contact-sheet-download',
  'practice-dashboard',
  'dashboard-goal-controls',
  'dashboard-goal-save',
  'dashboard-goal-clear',
] as const

const EXPECTED_DEFERRED_CONTAINER_IDS = [
  'camera-tools',
  'practice',
  'library-panel',
  'offline-panel',
] as const

const RESCUE_ORIGINAL_DOWNLOAD_IDS = ['reference-download', 'take-download'] as const

export function findUiVisibilityContractViolations(html: string, css: string): string[] {
  const violations: string[] = []
  const elements = parseHtmlElements(html)
  const byId = new Map<string, ParsedElement[]>()

  for (const element of elements) {
    if (!element.id) continue
    const list = byId.get(element.id)
    if (list) list.push(element)
    else byId.set(element.id, [element])
  }

  const body = elements.find(element => element.tag === 'body')
  if (!body || !body.attrs.has('data-comparison-only')) {
    violations.push('<body> 缺少 data-comparison-only 屬性，精簡介面契約失真。')
  }
  if (body?.attrs.has('data-deferred')) {
    violations.push('<body> 不可標記 data-deferred。')
  }

  const compareFieldset = byId.get('compare')?.[0]
  if (!compareFieldset || compareFieldset.tag !== 'fieldset') {
    violations.push('找不到 <fieldset id="compare"> 容器。')
  } else if (!compareFieldset.attrs.has('disabled')) {
    violations.push('<fieldset id="compare"> 初始應為 disabled，避免缺片時誤開放比較微調。')
  }

  for (const id of CRITICAL_VISIBLE_AND_INDEPENDENT_IDS) {
    const matches = byId.get(id)
    if (!matches?.length) {
      violations.push(`缺少關鍵介面元素 #${id}。`)
      continue
    }
    for (const element of matches) {
      if (element.attrs.has('data-deferred')) {
        violations.push(`關鍵控制項 #${id} 不可標記 data-deferred。`)
      }
      const deferredAncestor = element.ancestors.find(ancestor => ancestor.hasDataDeferred)
      if (deferredAncestor) {
        violations.push(
          `關鍵控制項 #${id} 誤落入 [data-deferred] 祖先容器（<${deferredAncestor.tag}${deferredAncestor.id ? `#${deferredAncestor.id}` : ''}>）。`,
        )
      }
      if (element.ancestors.some(ancestor => ancestor.tag === 'fieldset' && ancestor.id === 'compare')) {
        violations.push(`獨立控制項 #${id} 誤落入會整組停用的 <fieldset id="compare"> 內。`)
      }
    }
  }

  // 原片下載在一般比較預覽暫藏，但在保存未確認救援模式下必須透過 ~ #save-result 顯示，因此需留在 #save-result 內且不可落入 #compare。
  for (const id of RESCUE_ORIGINAL_DOWNLOAD_IDS) {
    const matches = byId.get(id)
    if (!matches?.length) {
      violations.push(`缺少救援下載連結 #${id}。`)
      continue
    }
    for (const element of matches) {
      if (element.attrs.get('data-deferred') !== 'original') {
        violations.push(`救援下載連結 #${id} 應保持 data-deferred="original"。`)
      }
      if (!element.ancestors.some(ancestor => ancestor.id === 'save-result')) {
        violations.push(`救援下載連結 #${id} 必須位於 #save-result 內，否則 CSS 救援規則將無法生效。`)
      }
      if (element.ancestors.some(ancestor => ancestor.tag === 'fieldset' && ancestor.id === 'compare')) {
        violations.push(`救援下載連結 #${id} 不可位於 <fieldset id="compare"> 內。`)
      }
    }
  }

  for (const id of EXPECTED_DEFERRED_CONTAINER_IDS) {
    const element = byId.get(id)?.[0]
    if (!element) {
      violations.push(`缺少預期暫藏區塊 #${id}。`)
      continue
    }
    if (!element.attrs.has('data-deferred')) {
      violations.push(`預期暫藏區塊 #${id} 應維持 data-deferred 標記。`)
    }
  }

  const rules = parseCssRules(css)
  const hasDeferredHideRule = rules.some(rule => {
    const selectors = rule.selector.split(',').map(part => normalizeCssText(part))
    const display = getLastDisplayDeclaration(rule.declarations)
    return selectors.includes('body[data-comparison-only] [data-deferred]')
      && !!display && /^none\s*!important$/i.test(display)
  })
  if (!hasDeferredHideRule) {
    violations.push('web/style.css 缺少 body[data-comparison-only] [data-deferred] { display: none !important; } 隱藏契約。')
  }

  const hasStopGateRule = rules.some(rule => {
    const selectors = rule.selector.split(',').map(part => normalizeCssText(part))
    const display = getLastDisplayDeclaration(rule.declarations)
    return selectors.includes('body[data-comparison-only] #stop:not([data-stoppable])')
      && !!display && /^none\s*!important$/i.test(display)
  })
  if (!hasStopGateRule) {
    violations.push('web/style.css 缺少 body[data-comparison-only] #stop:not([data-stoppable]) 停止鍵顯示條件規則。')
  }

  const hasRescueRule = rules.some(rule => {
    const selectors = rule.selector.split(',').map(part => normalizeCssText(part).replaceAll("'", '"'))
    const display = getLastDisplayDeclaration(rule.declarations)
    return selectors.includes('body[data-comparison-only] #storage-recovery:not([hidden]) ~ #save-result [data-deferred="original"]:not([hidden])')
      && !!display && /^(?!none\b)[a-z-]+\s*!important$/i.test(display)
  })
  if (!hasRescueRule) {
    violations.push('web/style.css 缺少 #storage-recovery 救援原片下載覆寫規則。')
  }

  return violations
}

describe('UI data-deferred 與 #compare fieldset 可見性／禁用邊界合約', () => {
  const root = resolve(import.meta.dir, '../..')
  const html = readFileSync(resolve(root, 'web/index.html'), 'utf8')
  const css = readFileSync(resolve(root, 'web/style.css'), 'utf8')

  test('現有 web/index.html 與 web/style.css 完全符合可見性與獨立容器契約', () => {
    expect(findUiVisibilityContractViolations(html, css)).toEqual([])
  })

  test('能偵測出關鍵控制被 [data-deferred] 誤包或本身標記 data-deferred（含屬性換行、任意順序與無效 />）', () => {
    const wrappedStop = html.replace(
      '<button type="button" id="stop" class="stop">停止／取消</button>',
      '<div\n  class="oops"\n  data-deferred=""\n><button type="button" id="stop" class="stop">停止／取消</button></div>',
    )
    const wrappedViolations = findUiVisibilityContractViolations(wrappedStop, css)
    expect(wrappedViolations.some(msg => msg.includes('#stop') && msg.includes('[data-deferred]'))).toBe(true)

    const selfClosingWrapperStop = html.replace(
      '<button type="button" id="stop" class="stop">停止／取消</button>',
      '<div data-deferred /><button type="button" id="stop" class="stop">停止／取消</button></div>',
    )
    const selfClosingViolations = findUiVisibilityContractViolations(selfClosingWrapperStop, css)
    expect(selfClosingViolations.some(msg => msg.includes('#stop') && msg.includes('[data-deferred]'))).toBe(true)

    const directExportDeferred = html.replace(
      '<button type="button" id="export" class="primary">輸出單一 VS 影片</button>',
      '<button\n  class="primary"\n  data-deferred\n  id="export"\n  type="button"\n>輸出單一 VS 影片</button>',
    )
    const directViolations = findUiVisibilityContractViolations(directExportDeferred, css)
    expect(directViolations.some(msg => msg.includes('#export') && msg.includes('不可標記 data-deferred'))).toBe(true)
  })

  test('能偵測出獨立控制誤置入會整組停用的 #compare fieldset 內', () => {
    const monitorInsideCompare = html
      .replace(/<section id="audio-monitor-section"[\s\S]*?<\/section>/, '<!-- moved -->')
      .replace(
        '</fieldset>\n  <!-- 監聽切換獨立於 #compare 外',
        '<section id="audio-monitor-section" aria-labelledby="audio-monitor-title"><fieldset id="audio-monitor-controls"><select id="monitor-mode"></select><input id="monitor-ref-gain"><input id="monitor-self-gain"></fieldset></section>\n</fieldset>\n  <!-- 監聽切換獨立於 #compare 外',
      )
    const violations = findUiVisibilityContractViolations(monitorInsideCompare, css)
    expect(violations.some(msg => msg.includes('#audio-monitor-section') && msg.includes('id="compare"'))).toBe(true)
    expect(violations.some(msg => msg.includes('#monitor-mode') && msg.includes('id="compare"'))).toBe(true)
  })

  test('能正確處理 @media 區塊前後的 CSS 規則、捕捉條件規則誤縮，並對屬性順序與換行具容錯性', () => {
    const cssWithoutRescue = css.replace(
      'body[data-comparison-only] #storage-recovery:not([hidden]) ~ #save-result [data-deferred="original"]:not([hidden]) { display: inline-flex !important; }',
      '',
    )
    expect(findUiVisibilityContractViolations(html, cssWithoutRescue).some(msg => msg.includes('救援原片下載'))).toBe(true)

    const cssWithMediaBeforeRule = css.replace(
      'body[data-comparison-only] [data-deferred], body[data-comparison-only] #stop:not([data-stoppable]) { display: none !important; }',
      '@media (max-width: 600px) { .dummy { color: #fff; } }\nbody[data-comparison-only] [data-deferred], body[data-comparison-only] #stop:not([data-stoppable]) { display: none !important; }',
    )
    expect(findUiVisibilityContractViolations(html, cssWithMediaBeforeRule)).toEqual([])

    const cssWrappedInMediaPrint = css.replace(
      'body[data-comparison-only] [data-deferred], body[data-comparison-only] #stop:not([data-stoppable]) { display: none !important; }',
      '@media print { body[data-comparison-only] [data-deferred], body[data-comparison-only] #stop:not([data-stoppable]) { display: none !important; } }',
    )
    const wrappedMediaViolations = findUiVisibilityContractViolations(html, cssWrappedInMediaPrint)
    expect(wrappedMediaViolations.some(msg => msg.includes('[data-deferred]'))).toBe(true)
    expect(wrappedMediaViolations.some(msg => msg.includes('救援原片下載'))).toBe(false)

    const reorderedHtml = html
      .replace('<fieldset id="compare" disabled>', '<fieldset\n  disabled\n  class="compare-panel"\n  id="compare"\n>')
      .replace('id="reference-download" data-deferred="original"', 'data-deferred="original"\n  class="dl"\n  id="reference-download"')
    expect(findUiVisibilityContractViolations(reorderedHtml, css)).toEqual([])
  })
})
