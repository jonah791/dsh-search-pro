/**
 * 站内搜索接口探测与种子词扩展 —— 纯函数层（2026-10-16 · 论文迁移）。
 *
 * 来源：**Harnessing the Deep Web: Present and Future**（CIDR 2009 · arXiv:0909.1785）
 *   · **种子词生成**：从该站**已索引页面**里挑最具特征的词当查询词，迭代探测扩展 URL 前沿
 *   · **只需判定输入框的数据类型即可，不必理解表单语义**
 *   · **只有 GET 可索引，POST 不行**（结构性边界——本模块只做 GET）
 *   · **生成 URL 数 ∝ 底层数据库大小，而非查询组合数** ⇒ 选 N 个高特征词，**不穷举查询词**
 *
 * 本文件只放纯函数（可离线测）；网络 IO 在 discover-search-fetch.ts。
 *
 * 设计边界（如实）：
 *   · **JS 渲染型**搜索结果页拿不到（无 headless）⇒ 探测会判否，不是 bug
 *   · **POST 型**搜索做不到 ⇒ 探测会判否
 *   · 中文用 n-gram 而非分词器（零安装成本；且站点领域词分词器本就不认识）
 */

/** 常见站内搜索路径模板（GET；`{q}` 为查询词占位）。按「更可能命中」排序。 */
export const SEARCH_PATH_TEMPLATES: readonly string[] = [
  '/search?q={q}',
  '/search?keyword={q}',
  '/search?wd={q}',
  '/search?query={q}',
  '/search?word={q}',
  '/search/?q={q}',
  '/s?q={q}',
  '/so?q={q}',
  '/?s={q}',
  '/search.htm?q={q}',
  '/searchresult?q={q}',
]

/** 停用词：中文高频虚词 + 英文功能词——种子词提取要滤掉（否则「的」「和」会成为查询词） */
const STOPWORDS = new Set([
  '的', '了', '和', '是', '在', '有', '与', '及', '或', '为', '对', '从', '到', '把', '被',
  '这', '那', '你', '我', '他', '她', '它', '们', '个', '上', '下', '中', '大', '小', '不',
  '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '年', '月', '日', '时', '分',
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'are', 'was', 'were', 'you', 'your',
  'our', 'its', 'has', 'have', 'been', 'will', 'can', 'not', 'but', 'all', 'any', 'more',
])

/** 剥标签 + 解实体（够用即可，不做完整 HTML 解析） */
export function stripTags(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 取某标签的文本内容（首个命中） */
function firstTagText(html: string, tag: string): string {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i')
  const m = re.exec(html)
  return m ? stripTags(m[1] ?? '') : ''
}

/** 取全部某标签的文本内容 */
function allTagTexts(html: string, tag: string, max = 20): string[] {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'gi')
  const out: string[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null && out.length < max) {
    const t = stripTags(m[1] ?? '')
    if (t) out.push(t)
  }
  return out
}

/** 取全部链接锚文本（上限防爆） */
export function linkTexts(html: string, max = 60): string[] {
  const re = /<a\b[^>]*>([\s\S]*?)<\/a>/gi
  const out: string[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null && out.length < max) {
    const t = stripTags(m[1] ?? '')
    if (t.length >= 2 && t.length <= 30) out.push(t)
  }
  return out
}

/**
 * 从一段文本里抽候选词。
 * · 中文：连续 CJK 片段切 **2–4 字 n-gram**（不依赖分词器）
 * · 英文/数字：`[A-Za-z][A-Za-z0-9-]{2,}`
 * · 滤停用词、纯数字、超短
 */
export function termsFromText(text: string): string[] {
  const out: string[] = []
  const cjkRuns = text.match(/[\u4e00-\u9fa5]{2,}/g) ?? []
  for (const run of cjkRuns) {
    for (let n = 2; n <= 4; n++) {
      for (let i = 0; i + n <= run.length; i++) {
        const term = run.slice(i, i + n)
        if (!STOPWORDS.has(term)) out.push(term)
      }
    }
  }
  const latin = text.match(/[A-Za-z][A-Za-z0-9-]{2,}/g) ?? []
  for (const w of latin) {
    const low = w.toLowerCase()
    if (!STOPWORDS.has(low) && !/^\d+$/.test(low)) out.push(w)
  }
  return out
}

/**
 * 从 HTML 提取**种子词**（按「来源权重 × 词频 × 长度」排序取 top N）。
 *
 * 来源权重（论文的「已索引页面里最具特征的词」落地）：标题 3 > h1–h3 2 > 链接文本 1。
 */
export function extractSeedTerms(html: string, opts: { limit?: number } = {}): string[] {
  const limit = opts.limit ?? 8
  const score = new Map<string, number>()
  const add = (text: string, weight: number) => {
    for (const t of termsFromText(text)) {
      score.set(t, (score.get(t) ?? 0) + weight)
    }
  }
  add(firstTagText(html, 'title'), 3)
  for (const tag of ['h1', 'h2', 'h3']) {
    for (const t of allTagTexts(html, tag)) add(t, 2)
  }
  for (const t of linkTexts(html)) add(t, 1)

  return [...score.entries()]
    // 长度也是特征度的一部分（论文：挑「最具特征」的词，长词更具体）
    .map(([term, s]) => ({ term, s: s * Math.min(term.length, 6) }))
    .sort((a, b) => b.s - a.s || a.term.localeCompare(b.term))
    .slice(0, limit)
    .map((x) => x.term)
}

/** 把模板里的 `{q}` 换成编码后的查询词 */
export function buildSearchUrl(base: string, template: string, term: string): string {
  // 契约：模板里**必须**有 {q} 占位符（2026-12-10 修）。
  // 表单型探测命中的 `template` 是**标签**（如 `form[query]`）而不是 URL 模板，旧实现
  // 把它原样接在 base 后面，产出 https://arxiv.org/list/cs.AI/recentform:form[query]
  // 这种垃圾 URL——线上实测每次扫描白跑 5–6 次 400 请求、多花约 12 秒、并往 errors
  // 灌假错误。⇒ 违约就**响亮抛错**，由调用方按「这条路不可用」处理，绝不静默拼无效 URL。
  if (!template.includes('{q}')) {
    throw new Error(`模板不含 {q} 占位符（${template}）——它可能是表单标记而非 URL 模板，不支持换词扩展`)
  }
  const b = base.replace(/\/+$/, '')
  // 模板已是绝对 URL 时不能再加 base（否则拼成 https://ahttps://b/...）
  const tpl = /^https?:\/\//i.test(template) ? template : b + template
  return tpl.replace('{q}', encodeURIComponent(term))
}

/**
 * 判断响应是否**像**搜索结果页（而不是 404 / 首页原样 / 空壳）。
 *
 * 判据（三条都要，宁可判否——S2G-RAG 的「宁欠报」方向）：
 *  ① HTTP 状态是 2xx（由调用方保证，这里只看内容）
 *  ② 内容与「首页基线」**有实质差异**（同长度且同开头 ⇒ 判否）
 *  ③ 出现「结果结构」信号之一：查询词回显 / 列表项 / 分页 / 结果计数措辞
 *
 * ⚠ 这是**启发式**，不是语义理解——误判率未标定，故调用方必须把探测结果**如实报出**
 *   （「发现搜索接口」/「未发现」/「疑似但不确定」三态），不得静默当成确定事实。
 */
export function looksLikeSearchResults(
  html: string,
  term: string,
  baselineHtml = '',
): { ok: boolean; reason: string } {
  const body = stripTags(html)
  // ⚠ 长度**只作无信号时的兜底**，不作硬门槛（2026-10-16 实测抓出）：
  // 真实搜索结果页 stripTags 后可能只有 45 字，用「长度 ≥80」当门槛会把**真阳性**挡掉
  // ——这是「判据比对象严」的缺陷，不是样本的问题。尸体①（404 页）短**且无信号** ⇒ 仍判否。
  const tooShort = body.length < 80

  if (baselineHtml) {
    const base = stripTags(baselineHtml)
    if (base.length > 0 && body.length > 0) {
      const sameHead = body.slice(0, 400) === base.slice(0, 400)
      const lenRatio = body.length / base.length
      if (sameHead && lenRatio > 0.9 && lenRatio < 1.1) {
        return { ok: false, reason: '与首页基线几乎相同（查询词未生效，可能是静态首页）' }
      }
    }
  }

  const signals: string[] = []
  if (body.includes(term)) signals.push('查询词回显')
  if (/<li\b/i.test(html) && (html.match(/<li\b/gi) ?? []).length >= 5) signals.push('列表项≥5')
  if (/(下一页|下页|尾页|共\s*\d+\s*页|共\s*\d+\s*条|找到\s*\d+|约\s*\d+\s*条)/.test(body)) {
    signals.push('分页/计数措辞')
  }
  if (/(搜索?结果|检索结果|search\s+results?)/i.test(body)) signals.push('结果标题措辞')

  if (signals.length === 0) {
    return {
      ok: false,
      reason: tooShort
        ? '内容过短且无结果结构信号（可能是空壳或错误页）'
        : '无结果结构信号（可能无结果或非搜索页）',
    }
  }
  return { ok: true, reason: `命中信号：${signals.join('、')}` }
}

/** 探测结果的**三态**（不许把「疑似」说成「确定」） */
export type SearchProbeState = 'found' | 'not-found' | 'inconclusive'

export interface SearchProbe {
  template: string
  url: string
  state: SearchProbeState
  reason: string
}

// ── 从页面读搜索表单（不猜路径）────────────────────────────────────────
//
// 2026-10-16 实测驱动：两个站盲猜路径都撞墙（上师大 410「已废弃」/ gov.cn 403「禁止」），
// 而**正路是读页面自己的 `<form>`**——这也更符合论文原意（Harnessing 说「只需判定输入框的
// 数据类型」，即**假设已知输入框**，而不是猜 URL）。
//
// ⚠ POST 表单**标出来但不试**：论文的结构性边界——只有 GET 可索引。

export interface SearchForm {
  /** 绝对化的 action URL（空 action ⇒ 用页面自身 URL） */
  action: string
  method: 'get' | 'post'
  /** 文本类输入框的 name（只有 GET 能拼进 URL） */
  inputs: string[]
  /** 是否像搜索框（表单文案/placeholder 含「搜索/检索/查询/search」） */
  likely: boolean
  /** 判成 likely 的依据（可复核，不写感觉） */
  basis: string
}

/** 能承载关键词的文本类输入框 type */
const TEXT_INPUT_TYPES = new Set(['text', 'search', 'q', 'keyword', 'query', ''])

/**
 * 从 HTML 提取搜索表单。
 * · 只看**含文本输入框**的 form（没输入框的表单不可能是搜索）
 * · action 相对路径绝对化；空 action ⇒ 用页面自身 URL
 * · `likely` 判据：表单自身文本（含 placeholder）里出现搜索语义词
 */
export function extractSearchForms(html: string, pageUrl: string): SearchForm[] {
  const forms: SearchForm[] = []
  const formRe = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi
  let fm: RegExpExecArray | null
  while ((fm = formRe.exec(html)) !== null && forms.length < 20) {
    const attrs = fm[1] ?? ''
    const inner = fm[2] ?? ''
    const actionRaw = (/\baction\s*=\s*["']([^"']*)["']/i.exec(attrs)?.[1] ?? '').trim()
    const methodRaw = (/\bmethod\s*=\s*["']([^"']*)["']/i.exec(attrs)?.[1] ?? 'get').trim().toLowerCase()
    const method: 'get' | 'post' = methodRaw === 'post' ? 'post' : 'get'

    const inputs: string[] = []
    const inputRe = /<input\b([^>]*)>/gi
    let im: RegExpExecArray | null
    while ((im = inputRe.exec(inner)) !== null && inputs.length < 10) {
      const ia = im[1] ?? ''
      const type = (/\btype\s*=\s*["']([^"']*)["']/i.exec(ia)?.[1] ?? '').trim().toLowerCase()
      if (!TEXT_INPUT_TYPES.has(type)) continue
      const name = (/\bname\s*=\s*["']([^"']+)["']/i.exec(ia)?.[1] ?? '').trim()
      if (name) inputs.push(name)
    }
    if (inputs.length === 0) continue

    let action = ''
    try {
      action = actionRaw ? new URL(actionRaw, pageUrl).toString() : pageUrl
    } catch {
      continue
    }

    const placeholders = (inner.match(/placeholder\s*=\s*["']([^"']*)["']/gi) ?? []).join(' ')
    const hit = /(搜索|检索|查询|站内搜|search|query|find)/i.exec(stripTags(inner) + ' ' + placeholders)
    forms.push({
      action,
      method,
      inputs,
      likely: Boolean(hit),
      basis: hit ? `表单文案含「${hit[0]}」` : '表单内无搜索语义词（仍可能是搜索框）',
    })
  }
  return forms
}

/** 把表单拼成一个可 GET 的探测 URL（只支持 GET；POST 返回 null——论文的结构性边界） */
export function formToProbeUrl(form: SearchForm, term: string): string | null {
  if (form.method !== 'get') return null
  const name = form.inputs[0]
  if (!name) return null
  try {
    const u = new URL(form.action)
    u.searchParams.set(name, term)
    return u.toString()
  } catch {
    return null
  }
}
