import { defineRoute } from '../../../../src/server/routing.ts'
import { html } from '../../../../src/template/html.ts'
import { read } from '../../../../src/template/read.ts'
import Archive from '../machines/archive.ts'
import Gate from '../machines/gate.ts'
import Hall from '../machines/hall.ts'

export const GET = defineRoute({
  machines: [Gate, Hall, Archive],
  render: ({ GateMachine: gate, HallMachine: hall, ArchiveMachine: archive }: any) =>
    html`<!doctype html><html><head><title>t</title></head><body><p>name=${read(hall, (h: any) => h.name)} swept=${read(hall, (h: any) => h.swept)} noted=${read(archive, (a: any) => a.by)} touched=${read(gate, (g: any) => g.touchedBy)} fetched=${read(gate, (g: any) => g.fetchedBy)} end</p></body></html>`,
})
