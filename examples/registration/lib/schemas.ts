import * as v from 'valibot'

/**
 * The shape rules, as schemas. One definition, run on both tiers: the desk
 * machine declares its events with them, so Stator checks every payload
 * before a guard sees it, and the reg-form island runs the same field
 * schemas on blur for instant feedback. The server never trusts the
 * browser's copy.
 *
 * This module holds schemas and the constants they are built from, and
 * nothing a machine calls at runtime. That keeps the validator out of any
 * island that does not ask for a schema by name.
 */

export const TICKETS = ['general', 'student', 'vip'] as const
export type Ticket = (typeof TICKETS)[number]

export const MAX_SEATS_PER_PARTY = 6

const SHORT_NAME = 'A name needs at least two characters.'
const BAD_EMAIL = "That doesn't look like an email address."
const NO_SEATS = 'A party has at least one seat.'

export const Name = v.pipe(
  v.string(SHORT_NAME),
  v.trim(),
  v.minLength(2, SHORT_NAME),
  v.maxLength(60, 'Names fit in 60 characters.'),
)

// Deliberately simple: something@something.tld. Real deliverability is a
// send-a-mail problem, not a pattern problem.
export const Email = v.pipe(
  v.string(BAD_EMAIL),
  v.trim(),
  v.toLowerCase(),
  v.regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, BAD_EMAIL),
)

export const Seats = v.pipe(
  v.number(NO_SEATS),
  v.integer(NO_SEATS),
  v.minValue(1, NO_SEATS),
  v.maxValue(MAX_SEATS_PER_PARTY, `Parties top out at ${MAX_SEATS_PER_PARTY} seats.`),
)

export const AttendeeId = v.string('An attendee id is a string.')

/** A whole submission. What comes out is normalized: a trimmed name, a
 *  lowercased email, and `updates` (the marketing opt-in, optional by
 *  nature) as a plain boolean. */
export const Registration = v.object({
  name: Name,
  email: Email,
  seats: Seats,
  ticket: v.picklist(TICKETS, 'Pick a ticket type.'),
  updates: v.optional(v.boolean(), false),
})

/** A registration after the schema has run: what guards, emits and the
 *  roster work with. */
export type Registration = v.InferOutput<typeof Registration>
