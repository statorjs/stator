/**
 * The questions a room can ask. A room is made from one of these, so nothing
 * a visitor types is ever shown to another visitor.
 */
export type Preset = { id: string; question: string; options: readonly string[] }

export const PRESETS: readonly Preset[] = [
  {
    id: 'friday',
    question: 'What are we doing on Friday?',
    options: ['Bowling', 'Karaoke', 'Board games', 'Staying in'],
  },
  {
    id: 'lunch',
    question: 'Where is lunch?',
    options: ['Noodles', 'Tacos', 'Sandwiches', 'The place with the soup'],
  },
  {
    id: 'film',
    question: 'Which film tonight?',
    options: ['Something funny', 'Something scary', 'A documentary', 'An old favorite'],
  },
  {
    id: 'standup',
    question: 'When should standup be?',
    options: ['9:00', '9:30', '10:00', 'After lunch'],
  },
]

export const PRESET_IDS = PRESETS.map((p) => p.id)

export function presetOf(id: string): Preset | undefined {
  return PRESETS.find((p) => p.id === id)
}
