import path from 'node:path'
import { fileURLToPath } from 'node:url'
import reactHooks from 'eslint-plugin-react-hooks'
import tseslint from 'typescript-eslint'

const root = path.dirname(fileURLToPath(import.meta.url))

function normalize(filePath) {
  return path.relative(root, filePath).split(path.sep).join('/')
}

function areaOf(rel) {
  if (rel.startsWith('packages/shared/')) return 'shared'
  if (rel.startsWith('apps/server/')) return 'server'
  if (rel.startsWith('apps/web/')) return 'web'
  return null
}

function webFeatureOf(rel) {
  const match = rel.match(/^apps\/web\/src\/features\/([^/]+)\//)
  return match ? match[1] : null
}

const SHARED_FORBIDDEN_EXTERNALS = new Set([
  'react',
  'react-dom',
  '@nestjs/common',
  '@nestjs/core',
  'drizzle-orm',
  '@electric-sql/pglite',
  'pg',
])

/**
 * 本地轻量架构门禁插件（沿用 dsh-comfyui-workbench 风格）：
 * 1. Monorepo 包与前后端隔离（shared 纯净度、server/web 互不越界）；
 * 2. 前端按业务域高内聚低耦合（跨 feature 只允许导入对方 index 出口，禁止深层引用内部文件）；
 * 3. 单文件硬性 800 行红线（500 行 warn）。
 */
const atelierPlugin = {
  rules: {
    'module-boundaries': {
      meta: {
        type: 'problem',
        docs: {
          description: '强制执行 Monorepo 包隔离、前后端隔离与前端业务域低耦合边界',
        },
        schema: [],
      },
      create(context) {
        const filename = context.filename
        if (!filename || filename === '<input>') return {}
        const rel = normalize(filename)
        const fromArea = areaOf(rel)
        if (!fromArea) return {}
        const fromFeature = webFeatureOf(rel)

        function checkTarget(node, target) {
          if (typeof target !== 'string' || target.length === 0) return

          if (!target.startsWith('.')) {
            if (fromArea === 'shared' && (SHARED_FORBIDDEN_EXTERNALS.has(target) || target.startsWith('@atelier/'))) {
              context.report({
                node,
                message: `packages/shared 必须保持纯类型/无框架依赖，禁止引入 "${target}"`,
              })
            }
            if (fromArea === 'web' && target === '@atelier/server') {
              context.report({ node, message: '违反前后端隔离：apps/web 禁止导入 @atelier/server' })
            }
            if (fromArea === 'server' && target === '@atelier/web') {
              context.report({ node, message: '违反前后端隔离：apps/server 禁止导入 @atelier/web' })
            }
            return
          }

          const resolved = path.resolve(path.dirname(filename), target)
          const toRel = normalize(resolved).replace(/\.(js|mjs|ts|tsx)$/, '')
          const toArea = areaOf(toRel)

          if (toArea && toArea !== fromArea) {
            if (fromArea === 'shared') {
              context.report({
                node,
                message: `违反共享层纯净度：packages/shared 禁止反向依赖 ${toArea}`,
              })
              return
            }
            if ((fromArea === 'web' && toArea === 'server') || (fromArea === 'server' && toArea === 'web')) {
              context.report({
                node,
                message: `违反前后端隔离：${fromArea} 禁止直接导入 ${toArea}（共享契约请放到 packages/shared）`,
              })
              return
            }
          }

          if (fromArea === 'web') {
            const toFeature = webFeatureOf(`${toRel}.ts`)
            if (toFeature && toFeature !== fromFeature) {
              const isBarrel = toRel === `apps/web/src/features/${toFeature}/index`
              if (!isBarrel) {
                context.report({
                  node,
                  message: `违反业务域封装边界：跨目录引用 features/${toFeature} 时请仅通过 features/${toFeature}/index.js 公共出口导入，禁止直连内部文件 "${target}"`,
                })
              }
            }
          }
        }

        return {
          ImportDeclaration(node) {
            checkTarget(node.source, node.source.value)
          },
          ExportNamedDeclaration(node) {
            if (node.source) checkTarget(node.source, node.source.value)
          },
          ExportAllDeclaration(node) {
            if (node.source) checkTarget(node.source, node.source.value)
          },
          ImportExpression(node) {
            if (node.source?.type === 'Literal' && typeof node.source.value === 'string') {
              checkTarget(node.source, node.source.value)
            }
          },
        }
      },
    },
    'max-lines-hard': {
      meta: {
        type: 'problem',
        docs: {
          description: '强制单文件不超过 800 行硬性上限',
        },
        schema: [
          {
            type: 'object',
            properties: { max: { type: 'integer', minimum: 1 } },
            additionalProperties: false,
          },
        ],
      },
      create(context) {
        const max = context.options[0]?.max ?? 800
        return {
          Program(node) {
            const count = context.sourceCode.lines.length
            if (count > max) {
              context.report({
                node,
                loc: { line: max + 1, column: 0 },
                message: `文件共 ${count} 行，已超过硬性上限 ${max} 行，请按正交职责拆出深模块。`,
              })
            }
          },
        }
      },
    },
  },
}

export default [
  {
    ignores: [
      '**/dist/**',
      '**/.test-dist/**',
      '**/node_modules/**',
      'data/**',
      'doc/**',
      'apps/server/drizzle/**',
      'playwright-report/**',
      'test-results/**',
    ],
  },
  {
    files: [
      'packages/shared/src/**/*.{ts,tsx}',
      'apps/server/src/**/*.{ts,tsx}',
      'apps/web/src/**/*.{ts,tsx}',
      'e2e/**/*.ts',
      'playwright.config.ts',
    ],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        ecmaFeatures: { jsx: true },
      },
    },
    plugins: {
      atelier: atelierPlugin,
      '@typescript-eslint': tseslint.plugin,
    },
    rules: {
      'atelier/module-boundaries': 'error',
      'atelier/max-lines-hard': ['error', { max: 800 }],
      'max-lines': ['warn', { max: 500, skipBlankLines: false, skipComments: false }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': ['error', { prefer: 'type-imports', fixStyle: 'separate-type-imports' }],
      '@typescript-eslint/no-duplicate-enum-values': 'error',
      '@typescript-eslint/no-non-null-asserted-optional-chain': 'error',
      'no-debugger': 'error',
      'no-var': 'error',
      'prefer-const': 'error',
      eqeqeq: ['error', 'always', { null: 'ignore' }],
    },
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    plugins: {
      'react-hooks': reactHooks,
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
  },
]
