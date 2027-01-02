import * as v from 'valibot'

/**
 * The shape of a customer, as schemas. The routes that write a customer
 * declare what they accept with them, so a form that fails is refused, with a
 * message for each field, before a handler runs. A form posts text, and each
 * route says which fields to read as a number or a yes or no.
 *
 * Only shape lives here. Whether an email is already taken is a question for
 * the database, and it answers when the row is written.
 */

export const PLANS = ['free', 'team', 'business'] as const
export type Plan = (typeof PLANS)[number]

export const MAX_SEATS = 500

const SHORT_NAME = 'A name needs at least two characters.'
const BAD_EMAIL = "That doesn't look like an email address."
const BAD_SEATS = `Seats is a whole number from 1 to ${MAX_SEATS}.`

export const Name = v.pipe(
  v.string(SHORT_NAME),
  v.trim(),
  v.minLength(2, SHORT_NAME),
  v.maxLength(80, 'Names fit in 80 characters.'),
)

export const Email = v.pipe(
  v.string(BAD_EMAIL),
  v.trim(),
  v.toLowerCase(),
  v.regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, BAD_EMAIL),
)

export const Seats = v.pipe(
  v.number(BAD_SEATS),
  v.integer(BAD_SEATS),
  v.minValue(1, BAD_SEATS),
  v.maxValue(MAX_SEATS, BAD_SEATS),
)

export const CustomerId = v.pipe(v.number(), v.integer(), v.minValue(1))

/** What a form sends for a customer, new or edited. */
export const CustomerFields = v.object({
  name: Name,
  email: Email,
  plan: v.picklist(PLANS, 'Pick a plan.'),
  seats: Seats,
  active: v.boolean(),
})
export type CustomerFields = v.InferOutput<typeof CustomerFields>

/** An edit: the fields, the row they are for, and the version of the row the
 *  form was opened with. */
export const CustomerEdit = v.object({
  id: CustomerId,
  version: v.pipe(v.number(), v.integer(), v.minValue(1)),
  ...CustomerFields.entries,
})
