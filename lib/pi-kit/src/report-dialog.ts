/** A scrollable Markdown report in a bordered overlay: Esc/Enter closes, arrows, PgUp/PgDn, Home/End and the wheel scroll. */
import type { Theme } from '@earendil-works/pi-coding-agent'
import { getMarkdownTheme } from '@earendil-works/pi-coding-agent'
import { Markdown, matchesKey, truncateToWidth, visibleWidth, type Component, type TUI, type TuiMouseEvent } from '@earendil-works/pi-tui'
import { dialogRows, wheelAsArrows } from './dialog.ts'

/** UI-only viewport: opening/closing it never appends session content. */
export class ReportDialog implements Component {
  private offset = 0
  private pageSize = 1
  private lineCount = 0
  private readonly document: Markdown

  constructor(private readonly tui: TUI, private readonly theme: Theme, report: string, private readonly done: () => void, private readonly title: string) {
    this.document = new Markdown(report, 0, 0, getMarkdownTheme())
  }

  invalidate(): void { this.document.invalidate() }

  render(width: number): string[] {
    if (width < 1) return []
    const bodyWidth = Math.max(1, width - 4)
    const content = this.document.render(bodyWidth)
    this.lineCount = content.length
    // Keep the footer visible on short terminals, including after a resize.
    // Fixed lines: 2 borders, footer.
    this.pageSize = dialogRows(this.tui, 3)
    this.offset = Math.max(0, Math.min(this.offset, this.lineCount - this.pageSize))
    const border = (text: string) => this.theme.fg('border', text)
    const row = (text: string) => {
      const fitted = truncateToWidth(text, bodyWidth, '…')
      return border('┃') + ` ${fitted}${' '.repeat(Math.max(0, bodyWidth - visibleWidth(fitted)))} ` + border('┃')
    }
    const title = truncateToWidth(` ${this.title} `, Math.max(0, width - 2), '…')
    const range = `${this.lineCount ? this.offset + 1 : 0}–${Math.min(this.offset + this.pageSize, this.lineCount)}/${this.lineCount}`
    const lines = [border(`┏${title}${'━'.repeat(Math.max(0, width - 2 - visibleWidth(title)))}┓`),
      ...Array.from({ length: this.pageSize }, (_, i) => row(content[this.offset + i] ?? '')),
      row(this.theme.fg('dim', `Esc close · ↑↓ scroll · PgUp/PgDn · ${range}`)),
      border(`┗${'━'.repeat(Math.max(0, width - 2))}┛`)]
    return lines.map((line) => truncateToWidth(line, width, ''))
  }

  handleMouse(event: TuiMouseEvent) { return wheelAsArrows(event, (key) => this.handleInput(key)) }

  handleInput(data: string): void {
    if (matchesKey(data, 'escape') || matchesKey(data, 'ctrl+c') || matchesKey(data, 'enter')) return this.done()
    if (matchesKey(data, 'up')) this.offset--
    else if (matchesKey(data, 'down')) this.offset++
    else if (matchesKey(data, 'pageUp')) this.offset -= this.pageSize
    else if (matchesKey(data, 'pageDown')) this.offset += this.pageSize
    else if (matchesKey(data, 'home')) this.offset = 0
    else if (matchesKey(data, 'end')) this.offset = this.lineCount
    else return
    this.offset = Math.max(0, Math.min(this.offset, this.lineCount - this.pageSize))
    this.tui.requestRender()
  }
}
