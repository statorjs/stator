/* @stator contract=2 compiler=4.0.0-next.0 */
import {
  classList,
  defer,
  each,
  html,
  match,
  on,
  once,
  ownContent,
  read,
  spreadAttrs,
  styleList,
  trustedMarkup,
  when,
} from '@statorjs/stator/template'
import Image from './image.stator.ts'
import { getPicture, type PictureProps, SOURCE_TYPES } from './images.ts'

export default function (props: PictureProps) {
  const p = props
  const { sources } = getPicture(p)
  return html`${sources.length === 0 ? html`${Image({ ...p })}` : html`<picture>${sources.map((s) => html`<source media="${s.media}" type="${SOURCE_TYPES[s.format]}" srcset="${s.srcset}" sizes="${s.sizes}">`)}${Image({ ...p })}</picture>`}`
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbInBpY3R1cmUuc3RhdG9yIl0sInNvdXJjZXNDb250ZW50IjpbIi0tLVxuaW1wb3J0IHsgZ2V0UGljdHVyZSwgU09VUkNFX1RZUEVTLCB0eXBlIFBpY3R1cmVQcm9wcyB9IGZyb20gJy4vaW1hZ2VzLnRzJ1xuaW1wb3J0IEltYWdlIGZyb20gJy4vaW1hZ2Uuc3RhdG9yJ1xuXG5jb25zdCBwID0gU3RhdG9yLnByb3BzPFBpY3R1cmVQcm9wcz4oKVxuY29uc3QgeyBzb3VyY2VzIH0gPSBnZXRQaWN0dXJlKHApXG4tLS1cbntzb3VyY2VzLmxlbmd0aCA9PT0gMCA/IChcbiAgPEltYWdlIHsuLi5wfSAvPlxuKSA6IChcbiAgPHBpY3R1cmU+XG4gICAge3NvdXJjZXMubWFwKChzKSA9PiAoXG4gICAgICA8c291cmNlIG1lZGlhPXtzLm1lZGlhfSB0eXBlPXtTT1VSQ0VfVFlQRVNbcy5mb3JtYXRdfSBzcmNzZXQ9e3Muc3Jjc2V0fSBzaXplcz17cy5zaXplc30gLz5cbiAgICApKX1cbiAgICA8SW1hZ2Ugey4uLnB9IC8+XG4gIDwvcGljdHVyZT5cbil9XG4iXSwibmFtZXMiOltdLCJtYXBwaW5ncyI6Ijs7QUFDQTtBQUNBOzs7RUFFQSxVQUFVO0VBQ1Y7Z0JBRUM7RUFDQyxPQUFBLFdBQVcsTUFBSztBQUNsQjtFQUNFLGdCQUNHO01BQ0Msc0JBQWUsa0JBQWUsbUNBQWdDLG9CQUFpQixXQUFXO0lBQzVGLEtBQ0EsV0FBVyxnQkFDSDtBQUNaOzsifQ==
