import { Global, Module } from '@nestjs/common'
import { MediaController } from './media.controller.js'
import { WorkbenchService } from './workbench.service.js'

@Global()
@Module({
  controllers: [MediaController],
  providers: [WorkbenchService],
  exports: [WorkbenchService],
})
export class WorkbenchModule {}
