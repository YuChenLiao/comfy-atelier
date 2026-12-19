/**
 * 为本地开发仓库启用 `.githooks`（ESLint 模块边界检查、TypeScript 类型检查、推送前全量验证）。
 *
 * 故意不挂在 `package.json` 的 `prepare` 生命周期里，避免无 `.git` 环境安装时误触发。
 * 克隆后运行 `pnpm hooks:install` 即可启用。
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const gitMarker = path.join(repoRoot, '.git')

if (!fs.existsSync(gitMarker)) {
  console.log('[hooks:install] 未检测到 .git（非源码仓库目录），已跳过 git hooks 配置。')
  process.exit(0)
}

execFileSync('git', ['config', 'core.hooksPath', '.githooks'], { cwd: repoRoot, stdio: 'inherit' })
console.log('[hooks:install] 已启用仓库原生 hooks：core.hooksPath = .githooks')
