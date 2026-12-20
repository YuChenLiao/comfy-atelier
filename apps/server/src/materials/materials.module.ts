import { Global, Module } from '@nestjs/common'
import { MaterialsController } from './materials.controller.js'
import { MaterialsService } from './materials.service.js'

@Global()
@Module({
  controllers: [MaterialsController],
  providers: [MaterialsService],
  exports: [MaterialsService],
})
export class MaterialsModule {}
