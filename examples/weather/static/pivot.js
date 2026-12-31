// Loaded as a plain blocking script right after the pivot, so it runs before
// the first frame. Each place is its own page, and moving between two of them
// is a real navigation. This does the three things CSS cannot:
//   1. pans the header row so the current place's header is in view,
//   2. tells the browser's view transition which way the page is going, by
//      the order of the headers, on the page that leaves and the one that
//      arrives, so the panel slides the right way,
//   3. turns a sideways swipe into a move to the neighbouring place.
// A browser with no cross-document view transitions gets the pan and the
// swipe, and a plain page load between places.
;(() => {
  const P = document.querySelector('.pivot')
  const links = () => Array.from(P?.querySelectorAll('a.pivot-name') ?? [])
  const order = () => links().map((a) => new URL(a.href, location.href).pathname)
  const current = P?.querySelector('[aria-current]')
  if (P && current) P.scrollLeft = current.offsetLeft - P.offsetLeft

  function idx(url) {
    try {
      const u = new URL(url, location.href)
      return u.origin === location.origin ? order().indexOf(u.pathname) : -1
    } catch (_e) {
      return -1
    }
  }
  function mark(transition, from, to) {
    const a = idx(from)
    const b = idx(to)
    if (!transition?.types || a < 0 || b < 0 || a === b) return
    transition.types.add('pivot')
    transition.types.add(b > a ? 'fwd' : 'back')
  }

  let tapped = null
  document.addEventListener(
    'click',
    (e) => {
      const link = e.target?.closest?.('a[href]')
      tapped = link ? link.href : null
    },
    true,
  )
  addEventListener('pageswap', (e) => {
    mark(e.viewTransition, location.href, e.activation?.entry?.url || tapped)
  })
  addEventListener('pagereveal', (e) => {
    const from = (self.navigation && navigation.activation?.from?.url) || document.referrer
    mark(e.viewTransition, from, location.href)
  })

  // Something under the finger that scrolls sideways itself keeps the swipe.
  function sideways(el) {
    for (; el && el !== document.body; el = el.parentElement) {
      if (el.closest?.('.pivot,input,textarea,[data-no-swipe]')) return true
      const cs = getComputedStyle(el)
      if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll') && el.scrollWidth > el.clientWidth)
        return true
    }
    return false
  }
  let swipe = null
  addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length !== 1 || idx(location.href) < 0) {
        swipe = null
        return
      }
      const t = e.touches[0]
      swipe = {
        x: t.clientX,
        y: t.clientY,
        t: Date.now(),
        ok: t.clientX > 24 && t.clientX < innerWidth - 24 && !sideways(e.target),
      }
    },
    { passive: true },
  )
  addEventListener(
    'touchend',
    (e) => {
      const s = swipe
      swipe = null
      if (!s?.ok || e.touches.length) return
      const t = e.changedTouches[0]
      const dx = t.clientX - s.x
      const dy = t.clientY - s.y
      if (Date.now() - s.t > 600 || Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.6) return
      const paths = order()
      const next = paths[idx(location.href) + (dx < 0 ? 1 : -1)]
      if (!next) return
      tapped = location.origin + next
      location.href = next
    },
    { passive: true },
  )
})()
