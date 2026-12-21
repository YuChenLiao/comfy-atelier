import { Global, Module } from '@nestjs/common'
import { BackgroundJobsService } from './background-jobs.service.js'
import { JobsController } from './jobs.controller.js'

@Global()
@Module({
  controllers: [JobsController],
  providers: [BackgroundJobsService],
  exports: [BackgroundJobsService],
})
export class JobsModule {}
