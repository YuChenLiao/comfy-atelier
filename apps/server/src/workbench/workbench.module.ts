import { Global, Module } from '@nestjs/common'
import { MediaController } from './media.controller.js'
import { RunSyncService } from './run-sync.service.js'
import { WorkbenchService } from './workbench.service.js'

@Global()
@Module({
  controllers: [MediaController],
  providers: [WorkbenchService, RunSyncService],
  exports: [WorkbenchService, RunSyncService],
})
export class WorkbenchModule {}
