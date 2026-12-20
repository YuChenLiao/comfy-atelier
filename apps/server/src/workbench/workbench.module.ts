import { Global, Module } from '@nestjs/common'
import { MediaController } from './media.controller.js'
import { RunSyncService } from './run-sync.service.js'
import { WorkbenchController } from './workbench.controller.js'
import { WorkbenchService } from './workbench.service.js'

@Global()
@Module({
  controllers: [MediaController, WorkbenchController],
  providers: [WorkbenchService, RunSyncService],
  exports: [WorkbenchService, RunSyncService],
})
export class WorkbenchModule {}
