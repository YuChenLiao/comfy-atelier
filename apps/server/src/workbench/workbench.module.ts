import { Global, Module } from '@nestjs/common'
import { CloudConfigController } from './cloud-config.controller.js'
import { CloudConfigService } from './cloud-config.service.js'
import { MediaController } from './media.controller.js'
import { RunSyncService } from './run-sync.service.js'
import { WorkbenchController } from './workbench.controller.js'
import { WorkbenchService } from './workbench.service.js'

@Global()
@Module({
  controllers: [MediaController, WorkbenchController, CloudConfigController],
  providers: [WorkbenchService, RunSyncService, CloudConfigService],
  exports: [WorkbenchService, RunSyncService, CloudConfigService],
})
export class WorkbenchModule {}
