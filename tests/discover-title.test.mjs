/**
 * 站点发现的标题抽取（2026-12-10 · lh-077e4438）。
 *
 * 事故形状：站点发现只收 URL、不抽标题 ⇒ intel 的「待判」清单里塞满没有内容的裸地址，
 * 判据「与手上的事有没有交集」对它们根本无从开始（实测 SUES 两目标 281 行，有标题 0 条）。
 *
 * 这里验三件，缺一件这个改动就是无分辨力的：
 *   ① 三级退化真的按序（og:title → title → h1）而不是随便命中一个
 *   ② 抽不到是 null / 不带键，**不是空串**（「没抽到」与「标题为空」是两件事）
 *   ③ 旧对象没有 titles 字段时不崩
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { extractTitle, siteToDiscovered } from '../lib/discover-site.js'

test('extractTitle：og:title 优先于 title（站点显式声明的才是内容标题）', () => {
  const html = '<html><head><title>上海工程技术大学</title>'
    + '<meta property="og:title" content="关于2027届毕业生图像采集的通知" /></head></html>'
  assert.equal(extractTitle(html), '关于2027届毕业生图像采集的通知')
})

test('extractTitle：没有 og:title 时退到 title', () => {
  const html = '<html><head><title>教务处 - 上海工程技术大学</title></head></html>'
  assert.equal(extractTitle(html), '教务处 - 上海工程技术大学')
})

test('extractTitle：前两者都空时退到首个 h1', () => {
  const html = '<html><head><title>   </title></head>'
    + '<body><h1>2026-2027 学年第一学期选课安排</h1></body></html>'
  assert.equal(extractTitle(html), '2026-2027 学年第一学期选课安排')
})

test('extractTitle：全都没有 ⇒ null（不是空串）', () => {
  assert.equal(extractTitle('<html><body><p>没有标题</p></body></html>'), null)
  assert.equal(extractTitle(''), null)
  assert.equal(extractTitle('<html><head><title></title></head></html>'), null)
})

test('extractTitle：HTML 实体被解码、空白被压缩（复用 stripTags）', () => {
  const html = '<title>A&amp;B   研究&nbsp;&nbsp;中心</title>'
  assert.equal(extractTitle(html), 'A&B 研究 中心')
})

/** 一份最小可用的 SiteDiscovery（只填该测试用得到的字段）。 */
const siteFixture = (over) => ({
  base: 'https://www.sues.edu.cn/',
  robots: { ok: true, sitemaps: [], disallow: [] },
  sitemapProbes: [],
  pages: ['https://www.sues.edu.cn/a', 'https://www.sues.edu.cn/b'],
  attachments: [],
  feeds: [],
  times: {},
  titles: { 'https://www.sues.edu.cn/a': '通知 A' },
  stats: { fetched: 2, failed: 0, maxDepthReached: 0, byExt: {}, failureRate: 0, pagesPerMinute: 0, elapsedMs: 0 },
  errors: [],
  coverage: { counts: { pages: 2, columns: 0, attachments: 0, feeds: 0 }, gaps: [] },
  search: { enabled: false, template: null, state: 'skipped', reason: '', terms: [], expanded: 0, forms: [] },
  ...over,
})

test('siteToDiscovered：抽到标题的带 title 键，没抽到的**不带该键**', () => {
  const out = siteToDiscovered(siteFixture({}))
  const a = out.find((i) => i.url.endsWith('/a'))
  const b = out.find((i) => i.url.endsWith('/b'))
  assert.equal(a.title, '通知 A')
  // 关键断言：是「没有这个键」，不是 title: undefined / ''。
  // 后者会被上层读成「这个页面标题是空的」——那是另一种事实。
  assert.equal('title' in b, false)
})

test('siteToDiscovered：旧对象缺 titles 字段时不崩且不带 title（运行时防御）', () => {
  assert.doesNotThrow(() => {
    const out = siteToDiscovered(siteFixture({ titles: undefined }))
    assert.equal(out.length, 2)
    assert.equal(out.every((i) => !('title' in i)), true)
  })
})
