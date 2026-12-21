#!/usr/bin/env node
/**
 * 零依赖 DAG 架构门禁（复用仓内 typescript AST 解析器）：
 * 1. 检查 packages/shared/src、apps/server/src、apps/web/src 全部业务源文件的文件级循环依赖（含 import type）；
 * 2. 检查后端业务域（apps/server/src/<domain>/）之间的域级 DAG 无环；
 * 3. 检查前端业务域（apps/web/src/features/<feature>/）之间的域级 DAG 无环。
 * 测试文件（*.test.ts / *.test.tsx / *.spec.ts / *.spec.tsx）与 *.d.ts 自动排除。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SCAN_AREAS = ['packages/shared/src', 'apps/server/src', 'apps/web/src']

function toPosix(filePath) {
  return path.relative(root, filePath).split(path.sep).join('/')
}

function isSourceFile(name) {
  if (!/\.(ts|tsx)$/.test(name)) return false
  if (name.endsWith('.d.ts')) return false
  if (/\.(test|spec)\.(ts|tsx)$/.test(name)) return false
  return true
}

function walkSources(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name)
    if (ent.isDirectory()) walkSources(full, out)
    else if (isSourceFile(ent.name)) out.push(full)
  }
  return out
}

function resolveRelativeTarget(fromFile, specifier) {
  if (!specifier.startsWith('.')) return null
  const stripped = path.resolve(path.dirname(fromFile), specifier).replace(/\.(js|mjs|cjs|ts|tsx)$/, '')
  const candidates = [
    `${stripped}.ts`,
    `${stripped}.tsx`,
    path.join(stripped, 'index.ts'),
    path.join(stripped, 'index.tsx'),
  ]
  for (const cand of candidates) {
    if (fs.existsSync(cand)) {
      const canonical = typeof fs.realpathSync.native === 'function'
        ? fs.realpathSync.native(cand)
        : fs.realpathSync(cand)
      return toPosix(canonical)
    }
  }
  return null
}

function collectImports(filePath) {
  const sourceText = fs.readFileSync(filePath, 'utf8')
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, false)
  const specifiers = new Set()

  const visit = node => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      specifiers.add(node.moduleSpecifier.text)
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      specifiers.add(node.moduleSpecifier.text)
    } else if (
      ts.isCallExpression(node)
      && node.expression.kind === ts.SyntaxKind.ImportKeyword
      && node.arguments.length === 1
      && ts.isStringLiteral(node.arguments[0])
    ) {
      specifiers.add(node.arguments[0].text)
    } else if (
      ts.isImportTypeNode(node)
      && ts.isLiteralTypeNode(node.argument)
      && ts.isStringLiteral(node.argument.literal)
    ) {
      specifiers.add(node.argument.literal.text)
    }
    ts.forEachChild(node, visit)
  }

  visit(sf)
  const resolved = []
  for (const spec of specifiers) {
    const target = resolveRelativeTarget(filePath, spec)
    if (target) resolved.push(target)
  }
  return resolved
}

function findCycles(graph) {
  const state = new Map() // 0/undef = unvisited, 1 = visiting, 2 = done
  const stack = []
  const seenKey = new Set()
  const cycles = []

  const dfs = u => {
    state.set(u, 1)
    stack.push(u)
    for (const v of graph.get(u) ?? []) {
      if (!graph.has(v)) continue
      const st = state.get(v)
      if (st === 1) {
        const idx = stack.indexOf(v)
        const cycle = stack.slice(idx)
        const minIdx = cycle.reduce((best, cur, i) => (cur < cycle[best] ? i : best), 0)
        const canonical = [...cycle.slice(minIdx), ...cycle.slice(0, minIdx)]
        const key = canonical.join(' -> ')
        if (!seenKey.has(key)) {
          seenKey.add(key)
          cycles.push([...canonical, canonical[0]])
        }
      } else if (!st) {
        dfs(v)
      }
    }
    stack.pop()
    state.set(u, 2)
  }

  for (const node of [...graph.keys()].sort()) {
    if (!state.has(node)) dfs(node)
  }
  return cycles
}

function collapseToDomainGraph(fileGraph, prefix) {
  const domainOf = rel => {
    if (!rel.startsWith(prefix)) return null
    const rest = rel.slice(prefix.length)
    const slash = rest.indexOf('/')
    return slash >= 0 ? rest.slice(0, slash) : null
  }

  const domainGraph = new Map()
  const edgeExamples = new Map() // `${du}->${dv}` -> string[]

  for (const [u, vs] of fileGraph) {
    const du = domainOf(u)
    if (!du) continue
    if (!domainGraph.has(du)) domainGraph.set(du, new Set())
    for (const v of vs) {
      const dv = domainOf(v)
      if (!dv || dv === du) continue
      domainGraph.get(du).add(dv)
      const edgeKey = `${du}->${dv}`
      const list = edgeExamples.get(edgeKey) ?? []
      if (list.length < 3) list.push(`${u} -> ${v}`)
      edgeExamples.set(edgeKey, list)
    }
  }

  const normalized = new Map([...domainGraph.entries()].map(([k, set]) => [k, [...set].sort()]))
  return { graph: normalized, edgeExamples }
}

const allFiles = SCAN_AREAS.flatMap(area => walkSources(path.join(root, area))).sort()
const fileGraph = new Map()
for (const file of allFiles) {
  fileGraph.set(toPosix(file), collectImports(file))
}

const fileCycles = findCycles(fileGraph)
const serverDomains = collapseToDomainGraph(fileGraph, 'apps/server/src/')
const serverCycles = findCycles(serverDomains.graph)
const webFeatures = collapseToDomainGraph(fileGraph, 'apps/web/src/features/')
const webCycles = findCycles(webFeatures.graph)

let hasError = false

if (fileCycles.length > 0) {
  hasError = true
  console.error(`\n[DAG 门禁失败] 发现 ${fileCycles.length} 处文件级循环依赖：`)
  for (const cycle of fileCycles) {
    console.error(`  - ${cycle.join(' -> ')}`)
  }
}

if (serverCycles.length > 0) {
  hasError = true
  console.error(`\n[DAG 门禁失败] 发现 ${serverCycles.length} 处后端业务域级循环依赖：`)
  for (const cycle of serverCycles) {
    console.error(`  - ${cycle.join(' -> ')}`)
    for (let i = 0; i < cycle.length - 1; i += 1) {
      const examples = serverDomains.edgeExamples.get(`${cycle[i]}->${cycle[i + 1]}`) ?? []
      for (const ex of examples) console.error(`      * ${ex}`)
    }
  }
}

if (webCycles.length > 0) {
  hasError = true
  console.error(`\n[DAG 门禁失败] 发现 ${webCycles.length} 处前端 Feature 域级循环依赖：`)
  for (const cycle of webCycles) {
    console.error(`  - ${cycle.join(' -> ')}`)
    for (let i = 0; i < cycle.length - 1; i += 1) {
      const examples = webFeatures.edgeExamples.get(`${cycle[i]}->${cycle[i + 1]}`) ?? []
      for (const ex of examples) console.error(`      * ${ex}`)
    }
  }
}

if (hasError) {
  process.exit(1)
}

console.log(
  `DAG 门禁通过：扫描 ${allFiles.length} 个源文件（文件级 0 环 / 后端 ${serverDomains.graph.size} 域 0 环 / 前端 ${webFeatures.graph.size} 域 0 环）`,
)
