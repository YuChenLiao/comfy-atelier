import { Body, Controller, Get, Inject, Param, Post } from '@nestjs/common'
import type { ApproveMemoryProposalInput, MemoryProposalDto } from '@atelier/shared'
import { MemoryService } from './memory.service.js'

@Controller('api')
export class MemoryController {
  constructor(@Inject(MemoryService) private readonly memory: MemoryService) {}

  @Get('conversations/:id/memory-proposals')
  async listByConversation(@Param('id') id: string): Promise<{ proposals: MemoryProposalDto[] }> {
    const proposals = await this.memory.listByConversation(id)
    return { proposals }
  }

  @Post('memory-proposals/:id/approve')
  approve(
    @Param('id') id: string,
    @Body() body?: ApproveMemoryProposalInput,
  ): Promise<MemoryProposalDto> {
    return this.memory.approveProposal(id, body)
  }

  @Post('memory-proposals/:id/reject')
  reject(@Param('id') id: string): Promise<MemoryProposalDto> {
    return this.memory.rejectProposal(id)
  }
}
