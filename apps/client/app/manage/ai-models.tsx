import { modelCalls } from '../../core/api'
import { AiModels } from '../../core/manage/AiModels'
import { FullOnly } from '../../core/manage/Sections'

export default function AiModelsRoute() {
  return (
    <FullOnly>
      <AiModels calls={modelCalls} />
    </FullOnly>
  )
}
