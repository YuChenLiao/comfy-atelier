import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ToolResultPart } from '@atelier/shared'
import { parseRagToolResult, RagCitationsDrawer } from './RagCitationsDrawer.js'

afterEach(() => {
  cleanup()
})

describe('RagCitationsDrawer', () => {
  it('renders collapsed summary and expands to fire hit navigation callbacks', () => {
    const part: ToolResultPart = {
      type: 'tool_result',
      callId: 'c-rag-1',
      name: 'atelier_knowledge_search',
      result: {
        ok: true,
        modeUsed: 'hybrid',
        tookMs: 9,
        degradedReason: '示例降级提示',
        hits: [
          {
            sourceType: 'workflow',
            sourceId: 'wf-1',
            title: '人物精修工作流',
            score: 0.03,
            matchedBy: 'hybrid',
            snippet: '支持面部局部重绘',
            metadata: { workflowId: 'wf-1' },
          },
          {
            sourceType: 'material_entry',
            sourceId: 'personal:char1',
            pack: 'personal',
            title: '白发红瞳少女',
            score: 0.025,
            matchedBy: 'lexical',
            snippet: '1girl, white hair, red eyes',
            metadata: { ref: 'personal:char1' },
          },
          {
            sourceType: 'asset_recipe',
            sourceId: 'asset-42',
            title: '雨夜星标成图',
            score: 0.02,
            matchedBy: 'vector',
            snippet: 'rainy neon alley',
            metadata: { assetId: 'asset-42' },
          },
        ],
      },
    }

    const parsed = parseRagToolResult(part)
    expect(parsed).not.toBeNull()

    const onUseWorkflow = vi.fn()
    const onOpenAssetById = vi.fn()
    const onOpenMaterialByRef = vi.fn()

    render(
      <RagCitationsDrawer
        citation={parsed!}
        query="人物精修"
        onUseWorkflow={onUseWorkflow}
        onOpenAssetById={onOpenAssetById}
        onOpenMaterialByRef={onOpenMaterialByRef}
      />,
    )

    // Collapsed by default
    expect(screen.getByText('知识库命中 3 条')).toBeInTheDocument()
    expect(screen.queryByText('人物精修工作流')).not.toBeInTheDocument()

    // Expand drawer
    fireEvent.click(screen.getByRole('button', { name: /知识库命中 3 条/ }))
    expect(screen.getByText(/示例降级提示/)).toBeInTheDocument()
    expect(screen.getByText('人物精修工作流')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /填入对话/ }))
    expect(onUseWorkflow).toHaveBeenCalledWith('wf-1')

    fireEvent.click(screen.getByRole('button', { name: /查看素材/ }))
    expect(onOpenMaterialByRef).toHaveBeenCalledWith('personal:char1', 'entry')

    fireEvent.click(screen.getByRole('button', { name: /查看成图/ }))
    expect(onOpenAssetById).toHaveBeenCalledWith('asset-42')
  })
})
