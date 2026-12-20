import { Global, Module } from '@nestjs/common'
import { WorkflowsModule } from '../workflows/workflows.module.js'
import { EmbeddingService } from './embedding/embedding.service.js'
import { RagChunksBuilder } from './rag-chunks.builder.js'
import { RagIngestionService } from './rag-ingestion.service.js'
import { RagSearchService } from './rag-search.service.js'
import { RagController } from './rag.controller.js'

@Global()
@Module({
  imports: [WorkflowsModule],
  controllers: [RagController],
  providers: [
    EmbeddingService,
    RagChunksBuilder,
    RagIngestionService,
    RagSearchService,
  ],
  exports: [
    EmbeddingService,
    RagIngestionService,
    RagSearchService,
  ],
})
export class RagModule {}
