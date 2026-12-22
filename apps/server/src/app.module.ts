import { Module } from '@nestjs/common'
import { AgentModule } from './agent/agent.module.js'
import { AnalyticsModule } from './analytics/analytics.module.js'
import { AssetsModule } from './assets/assets.module.js'
import { ChatModule } from './chat/chat.module.js'
import { DatabaseModule } from './database/database.module.js'
import { EventsModule } from './events/events.module.js'
import { JobsModule } from './jobs/jobs.module.js'
import { LlmModule } from './llm/llm.module.js'
import { MaterialsModule } from './materials/materials.module.js'
import { MemoryModule } from './memory/memory.module.js'
import { PipelinesModule } from './pipelines/pipelines.module.js'
import { PromptsModule } from './prompts/prompts.module.js'
import { RagModule } from './rag/rag.module.js'
import { SettingsModule } from './settings/settings.module.js'
import { VisionModule } from './vision/vision.module.js'
import { WorkbenchModule } from './workbench/workbench.module.js'
import { WorkflowsModule } from './workflows/workflows.module.js'

@Module({
  imports: [
    DatabaseModule,
    EventsModule,
    JobsModule,
    SettingsModule,
    WorkbenchModule,
    WorkflowsModule,
    AssetsModule,
    VisionModule,
    MaterialsModule,
    PipelinesModule,
    MemoryModule,
    PromptsModule,
    RagModule,
    LlmModule,
    AgentModule,
    AnalyticsModule,
    ChatModule,
  ],
})
export class AppModule {}
