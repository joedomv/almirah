import { FullOnly } from '../../core/manage/Sections'
import { ProviderKeys } from '../../core/manage/ProviderKeys'

export default function AiModelsRoute() {
  return (
    <FullOnly>
      <ProviderKeys />
    </FullOnly>
  )
}
