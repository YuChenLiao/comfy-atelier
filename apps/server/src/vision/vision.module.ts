import { Global, Module } from '@nestjs/common'
import { VlmCritiqueService } from './vlm-critique.service.js'

@Global()
@Module({
  providers: [VlmCritiqueService],
  exports: [VlmCritiqueService],
})
export class VisionModule {}
