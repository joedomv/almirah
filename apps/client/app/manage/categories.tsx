import { Categories } from '../../areas/finance/Categories'
import { FullOnly } from '../../core/manage/Sections'

export default function CategoriesRoute() {
  return (
    <FullOnly>
      <Categories />
    </FullOnly>
  )
}
