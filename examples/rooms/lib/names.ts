/**
 * A name for a visitor who has not been asked for one: an adjective and an
 * animal, picked from the session's reference so the same visitor gets the
 * same name each time they are asked, and moved along if someone in the room
 * already has it.
 */
const ADJECTIVES = [
  'Brisk', 'Calm', 'Clever', 'Dapper', 'Eager', 'Gentle', 'Jolly', 'Keen',
  'Lucky', 'Mellow', 'Nimble', 'Plucky', 'Quiet', 'Sunny', 'Tidy', 'Witty',
]
const ANIMALS = [
  'Otter', 'Heron', 'Badger', 'Finch', 'Lynx', 'Moth', 'Newt', 'Puffin',
  'Robin', 'Seal', 'Stoat', 'Swift', 'Tern', 'Vole', 'Wren', 'Yak',
]

function hash(text: string): number {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return h >>> 0
}

export function nameFor(reference: string, taken: ReadonlySet<string>): string {
  const start = hash(reference)
  const all = ADJECTIVES.length * ANIMALS.length
  for (let step = 0; step < all; step++) {
    const n = (start + step) % all
    const name = `${ADJECTIVES[n % ADJECTIVES.length]} ${ANIMALS[Math.floor(n / ADJECTIVES.length)]}`
    if (!taken.has(name)) return name
  }
  // Every name is taken: a very full room.
  return `Guest ${taken.size + 1}`
}
