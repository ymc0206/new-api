/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
const openTag = '<think>'
const closeTag = '</think>'

// Some relay channels wrap reasoning in the first content deltas. Only
// recognize leading blocks: tags inside a JavaScript string are literal.
export class AnimationFileStream {
  private output = ''
  private readonly lastLine: string

  constructor(private readonly prefix = '') {
    const end = prefix.trimEnd()
    this.lastLine = end.slice(end.lastIndexOf('\n') + 1).trimStart()
  }

  get source() {
    if (!this.prefix || !this.output) return this.prefix || this.output
    const next = this.output.trimStart()
    // A provider may ignore the continuation instruction and resend the file.
    if (
      next.startsWith(this.prefix) ||
      /^(?:\/\/ video-spec:|function\s+(?:renderScene|renderFrame|composeAudio)\s*\()/u.test(
        next
      )
    ) {
      return next
    }
    if (this.lastLine && next.startsWith(this.lastLine)) {
      return (
        this.prefix.slice(
          0,
          this.prefix.trimEnd().length - this.lastLine.length
        ) + next
      )
    }
    // A continuation can repeat just the end of the cut line. Skip an
    // exact, substantial overlap and still validate the assembled file.
    for (
      let length = Math.min(this.lastLine.length - 1, next.length, 512);
      length >= 24;
      length--
    ) {
      if (this.prefix.endsWith(next.slice(0, length))) {
        return this.prefix + next.slice(length)
      }
    }
    return this.prefix + this.output
  }

  get hasOutput() {
    return !!this.output.trim()
  }

  private reasoning = 0
  private thinking = false
  private pending = ''

  get received() {
    return { reasoning: this.reasoning, content: this.source.length }
  }

  append(type: 'reasoning' | 'content', chunk: string) {
    if (type === 'reasoning') {
      this.reasoning += chunk.length
      return
    }
    if (this.output) {
      this.output += chunk
      return
    }

    let text = this.pending + chunk
    this.pending = ''
    while (text) {
      if (!this.thinking) {
        const raw = text
        text = text.trimStart()
        if (text.length < openTag.length && openTag.startsWith(text)) {
          this.pending = this.prefix ? raw.slice(-256) : text
          return
        }
        if (!text.startsWith(openTag)) {
          this.output = this.prefix ? raw : text
          return
        }
        this.thinking = true
        text = text.slice(openTag.length)
      }

      const end = text.indexOf(closeTag)
      if (end < 0) {
        // Retain only a possible split closing tag, never the reasoning text.
        const start = text.lastIndexOf('<')
        if (start >= 0 && closeTag.startsWith(text.slice(start))) {
          this.pending = text.slice(start)
        }
        this.reasoning += text.length - this.pending.length
        return
      }
      this.reasoning += end
      this.thinking = false
      text = text.slice(end + closeTag.length)
    }
  }
}
