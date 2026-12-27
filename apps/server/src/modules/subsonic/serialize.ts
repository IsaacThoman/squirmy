/**
 * Renders a response payload in the `subsonic-response` envelope, as XML or JSON(P).
 *
 * Payloads are plain objects, written the way the JSON examples in the specification
 * look. XML follows the same rules as every other Subsonic server:
 *
 * - a string, number or boolean is an attribute, except a field named `value`, which is
 *   the element's text (`<genre songCount="3">Rock</genre>`, `<line start="0">…</line>`);
 * - an object is a child element named after its field;
 * - an array is one child element per item, named after the field; items that are
 *   strings or numbers become the element's text (`<isrc>USSM18300073</isrc>`);
 * - null and undefined are left out, in both formats.
 */
import { getVersion } from '../../lib/version.js'
import { API_VERSION, type Payload } from './protocol.js'

export type Format = 'xml' | 'json' | 'jsonp'

const XMLNS = 'http://subsonic.org/restapi'

export function envelope(status: 'ok' | 'failed', payload: Payload): Payload {
  return { status, version: API_VERSION, type: 'squirmy', serverVersion: getVersion(), openSubsonic: true, ...payload }
}

// Characters XML 1.0 cannot carry at all; tags occasionally contain them.
// oxlint-disable-next-line no-control-regex
const forbidden = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g

export const xmlText = (value: string): string => value.replace(forbidden, '')

/** Single-pass charCode scan that avoids regex and allocation when no escaping is needed. */
function escapeXml(value: string): string {
  const length = value.length
  let start = 0
  let out = ''
  for (let i = 0; i < length; i++) {
    const code = value.charCodeAt(i)
    if (code > 0x3e && code < 0xfffe) continue
    let replacement: string
    if (code === 38) replacement = '&amp;'
    else if (code === 60) replacement = '&lt;'
    else if (code === 62) replacement = '&gt;'
    else if (code === 34) replacement = '&quot;'
    else if (code === 39) replacement = '&apos;'
    else if ((code <= 0x1f && code !== 9 && code !== 10 && code !== 13) || code >= 0xfffe) replacement = ''
    else continue
    if (start === 0 && out === '') out = value.slice(0, i) + replacement
    else out += value.slice(start, i) + replacement
    start = i + 1
  }
  if (start === 0) return value
  return start < length ? out + value.slice(start) : out
}

/** Growable UTF-8 buffer writer that flattens each tag straight out of the V8 string heap. */
class XmlWriter {
  private buf = Buffer.allocUnsafe(1024)
  private pos = 0

  write(text: string): void {
    const length = text.length
    if (length === 0) return
    // Every UTF-16 code unit encodes to at most 3 UTF-8 bytes.
    const needed = this.pos + length * 3
    if (needed > this.buf.length) {
      let next = this.buf.length * 2
      while (next < needed) next *= 2
      const grown = Buffer.allocUnsafe(next)
      this.buf.copy(grown, 0, 0, this.pos)
      this.buf = grown
    }
    this.pos += this.buf.write(text, this.pos, 'utf8')
  }

  finish(): string {
    return this.buf.toString('utf8', 0, this.pos)
  }
}

function writeElement(writer: XmlWriter, name: string, value: unknown, extraAttributes = ''): void {
  const valueType = typeof value
  if (valueType === 'string') {
    writer.write(`<${name}>${escapeXml(value as string)}</${name}>`)
    return
  }
  if (valueType === 'number' || valueType === 'boolean') {
    writer.write(`<${name}>${value}</${name}>`)
    return
  }
  const obj = value as Payload
  let open = `<${name}${extraAttributes}`
  let text = ''
  let childKeys: string[] | null = null
  for (const key in obj) {
    const field = obj[key]
    if (field === undefined || field === null) continue
    const type = typeof field
    if (type === 'string') {
      if (key === 'value') {
        if (name === 'cueLine') {
          // XML normalizes literal attribute whitespace, which would invalidate the byte offsets.
          const escaped = escapeXml(field as string).replace(/[\t\n\r]/g, (char) => `&#${char.charCodeAt(0)};`)
          open += ` value="${escaped}"`
        } else {
          text = escapeXml(field as string)
        }
      } else {
        open += ` ${key}="${escapeXml(field as string)}"`
      }
    } else if (type === 'number' || type === 'boolean') {
      if (key === 'value') {
        if (name === 'cueLine') open += ` value="${field}"`
        else text = String(field)
      } else {
        open += ` ${key}="${field}"`
      }
    } else if (Array.isArray(field)) {
      if (field.length > 0) (childKeys ??= []).push(key)
    } else {
      (childKeys ??= []).push(key)
    }
  }
  if (!childKeys && !text) {
    writer.write(`${open}/>`)
    return
  }
  writer.write(text ? `${open}>${text}` : `${open}>`)
  if (childKeys) {
    for (let k = 0; k < childKeys.length; k++) {
      const key = childKeys[k]!
      const field = obj[key]
      if (Array.isArray(field)) {
        for (let i = 0; i < field.length; i++) writeElement(writer, key, field[i])
      } else {
        writeElement(writer, key, field)
      }
    }
  }
  writer.write(`</${name}>`)
}

/** Drops null fields during serialization so JSON matches XML without deep-cloning the payload. */
const omitNull = (_key: string, value: unknown) => (value === null ? undefined : value)

/** The response body and its content type. `callback` is required for JSONP and checked by the caller. */
export function serialize(format: Format, body: Payload, callback?: string): { contentType: string; body: string } {
  if (format === 'xml') {
    const writer = new XmlWriter()
    writer.write('<?xml version="1.0" encoding="UTF-8"?>\n')
    writeElement(writer, 'subsonic-response', body, ` xmlns="${XMLNS}"`)
    return { contentType: 'text/xml; charset=utf-8', body: writer.finish() }
  }
  const json = JSON.stringify({ 'subsonic-response': body }, omitNull)
  if (format === 'jsonp') return { contentType: 'application/javascript; charset=utf-8', body: `${callback}(${json});` }
  return { contentType: 'application/json; charset=utf-8', body: json }
}
