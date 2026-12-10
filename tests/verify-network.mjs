/**
 * 站点发现链路的手动网络验证（**不是单元测试**：依赖真实网络，故不叫 *.test.mjs，
 * 不会被 `node --test tests/*.test.mjs` 自动跑到）。
 *
 * 存在理由（2026-12-10 · 提交 547ae7d）：五个缺陷都是「根路径能用、带路径 0 页」这一类，
 * 而单测拿不到网络，只能靠这个脚本在真实站点上出读数。**只测根路径等于没测**——
 * 这五个缺陷活了两个月，正因为离线上从来没人拿带路径的 URL 试过。
 *
 * 用法（在插件根目录）：
 *   node tests/verify-network.mjs                                   # 默认 arxiv 列表页（带路径，最关键的那个）
 *   node tests/verify-network.mjs https://example.com/ 4            # 指定站点与页数上限
 *
 * 判据（输出的四个数）：
 *   · pages ≥ 1        —— 带路径的 URL 不许 0 页（修前恒为 0）
 *   · titlesKeys ≥ 1   —— 标题抽取链路通（修前恒为 0）
 *   · errors 里不得出现「...recentform:form[query]」这类把标签当路径的形状
 *   · errors 里至多一条「模板不含 {q}」——那是对表单型命中的**诚实**降级，不是故障
 */
import { discoverSite, siteToDiscovered } from '../lib/discover-site.js'

const url = process.argv[2] ?? 'https://arxiv.org/list/cs.AI/recent'
const maxPages = Number(process.argv[3] ?? 8)

const t0 = Date.now()
const site = await discoverSite(url, { maxPages, maxDepth: 1 })
const items = siteToDiscovered(site)

const hasTitle = (i) => typeof i.title === 'string' && i.title.trim() !== ''
const withT = items.filter(hasTitle)
const noT = items.filter((i) => !hasTitle(i))

console.log(JSON.stringify({
  site: url,
  elapsedMs: Date.now() - t0,
  // 站点骨架
  pages: site.pages.length,
  attachments: site.attachments.length,
  feeds: site.feeds.length,
  titlesKeys: Object.keys(site.titles ?? {}).length,
  stats: {
    fetched: site.stats.fetched,
    failed: site.stats.failed,
    failureRate: Math.round(site.stats.failureRate * 1000) / 1000,
  },
  // 判据本体
  discovered: items.length,
  withTitle: withT.length,
  titleRate: items.length ? Math.round((withT.length / items.length) * 1000) / 1000 : null,
  sampleWithTitle: withT.slice(0, 5).map((i) => ({
    title: String(i.title).slice(0, 55),
    url: i.url.slice(0, 70),
    source: i.source,
  })),
  sampleNoTitle: noT.slice(0, 3).map((i) => i.url.slice(0, 70)),
  errors: site.errors.slice(0, 5),
}, null, 2))
