// @env happy-dom
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { readFields } from '../src/client/form-fields.ts'

function form(html: string): HTMLFormElement {
  document.body.innerHTML = `<form>${html}</form>`
  return document.querySelector('form')!
}

afterEach(() => {
  document.body.innerHTML = ''
})

describe('readFields', () => {
  it('sends text, email and textarea controls as strings, empty ones included', () => {
    const f = form(
      `<input name="name" value="Ada"><input name="email" type="email" value=""><textarea name="note">hi</textarea>`,
    )
    assert.deepEqual(readFields(f), { name: 'Ada', email: '', note: 'hi' })
  })

  it('sends a number or range control as a number, and nothing when empty', () => {
    const f = form(
      `<input name="seats" type="number" value="3"><input name="age" type="number" value=""><input name="vol" type="range" min="0" max="10" value="7">`,
    )
    assert.deepEqual(readFields(f), { seats: 3, vol: 7 })
  })

  it('sends one checkbox as a boolean', () => {
    const f = form(`<input name="a" type="checkbox" checked><input name="b" type="checkbox">`)
    assert.deepEqual(readFields(f), { a: true, b: false })
  })

  it('sends checkboxes that share a name as the list of checked values', () => {
    const f = form(
      `<input name="days" type="checkbox" value="mon" checked><input name="days" type="checkbox" value="tue"><input name="days" type="checkbox" value="wed" checked>` +
        `<input name="none" type="checkbox" value="x"><input name="none" type="checkbox" value="y">`,
    )
    assert.deepEqual(readFields(f), { days: ['mon', 'wed'], none: [] })
  })

  it('sends the checked radio, and nothing when none is checked', () => {
    const f = form(
      `<input name="size" type="radio" value="s"><input name="size" type="radio" value="m" checked><input name="tone" type="radio" value="x">`,
    )
    assert.deepEqual(readFields(f), { size: 'm' })
  })

  it('sends a select as a string and a multiple select as a list', () => {
    const f = form(
      `<select name="plan"><option value="free">Free</option><option value="pro" selected>Pro</option></select>` +
        `<select name="tags" multiple><option value="a" selected>a</option><option value="b">b</option><option value="c" selected>c</option></select>`,
    )
    assert.deepEqual(readFields(f), { plan: 'pro', tags: ['a', 'c'] })
  })

  it('sends a date control as its ISO string', () => {
    const f = form(`<input name="on" type="date" value="2026-03-04">`)
    assert.deepEqual(readFields(f), { on: '2026-03-04' })
  })

  it('builds an object from a dotted name and a list from a [] name', () => {
    const f = form(
      `<input name="address.city" value="Leeds"><input name="address.geo.lat" type="number" value="53.8">` +
        `<input name="tags[]" value="a"><input name="tags[]" value="b"><input name="opt[]" type="checkbox" value="x" checked>`,
    )
    assert.deepEqual(readFields(f), {
      address: { city: 'Leeds', geo: { lat: 53.8 } },
      tags: ['a', 'b'],
      opt: ['x'],
    })
  })

  it('skips disabled controls, unnamed controls, buttons and file inputs', () => {
    const f = form(
      `<input name="a" value="1" disabled><input value="2"><button name="go" value="x">Go</button>` +
        `<input name="s" type="submit" value="Send"><input name="f" type="file">` +
        `<fieldset disabled><input name="inside" value="3"></fieldset><input name="kept" value="4">`,
    )
    assert.deepEqual(readFields(f), { kept: '4' })
  })

  it('sends the name and value of the button that submitted the form, and no other', () => {
    const f = form(
      `<input name="title" value="Hi"><button name="intent" value="draft">Save</button><button name="intent" value="publish">Publish</button>`,
    )
    const publish = f.querySelectorAll('button')[1]!
    assert.deepEqual(readFields(f, publish), { title: 'Hi', intent: 'publish' })
    assert.deepEqual(readFields(f, null), { title: 'Hi' })
    assert.deepEqual(readFields(f), { title: 'Hi' })
  })

  it('a pressed button with no name sends nothing', () => {
    const f = form(`<input name="title" value="Hi"><button>Go</button>`)
    assert.deepEqual(readFields(f, f.querySelector('button')), { title: 'Hi' })
  })

  it('ignores a name that would reach an object prototype', () => {
    const f = form(`<input name="__proto__.polluted" value="1"><input name="ok" value="2">`)
    assert.deepEqual(readFields(f), { ok: '2' })
    assert.equal(({} as Record<string, unknown>).polluted, undefined)
  })
})
