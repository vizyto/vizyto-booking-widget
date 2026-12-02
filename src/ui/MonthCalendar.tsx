import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import {
  availabilityLevel, canShiftWeek, horizonMonths, monthCells, shiftWeek, weekDates, weekHolds, weekMonthAnchor, weekStartOf,
  type AvailabilityLevel,
} from '../calendar'
import { dayNum, fullDate, monthOf, monthTitle, ymd } from '../dates'
import { ChevronDown, ChevronLeft, ChevronRight } from './icons'

/**
 * The month calendar of every "when" step (visit, rental, table), the widget's
 * copy of the app's BookingMonthCalendar ("Czysty miesiąc", vizyto #1168): a
 * whole month of round day cells on the fill surface, no frames and no view
 * tabs. A day carries a bar that tells how much of it is free in three levels
 * (colour AND length), a promoted day a dot in its corner.
 *
 * The horizon (`days`) decides which months exist and which days can be picked;
 * weeks wholly behind the first horizon day are left out, so late in a month the
 * hours stay on screen instead of rows of grey.
 *
 * A step that passes `onCollapsedChange` lets the month fold (vizyto #1189): a
 * day the customer taps folds it to the week strip that holds the day, so the
 * hours below come up on a phone; the month title unfolds it again.
 */
const DOW = ['Pn', 'Wt', 'Śr', 'Cz', 'Pt', 'Sb', 'Nd']
const SWIPE_THRESHOLD = 50
// The widget's motion tokens (--vz-dur-in, --vz-dur-out, --vz-ease-out), for WAAPI.
const DUR_IN = 280
const DUR_OUT = 160
const EASE_OUT = 'cubic-bezier(.22,1,.36,1)'

const reducedMotion = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** The element above `node`, across the shadow root into the host page. */
const parentAcross = (node: HTMLElement): HTMLElement | null => {
  if (node.parentElement) return node.parentElement
  const root = node.getRootNode()
  return root instanceof ShadowRoot ? (root.host as HTMLElement) : null
}

/**
 * The nearest ancestor that scrolls vertically (the window's body, or a scroll box
 * of the host page around an inline embed), or null for the page itself.
 */
function scrollParentOf(element: HTMLElement): HTMLElement | null {
  for (let node = parentAcross(element); node; node = parentAcross(node)) {
    const { overflowY } = getComputedStyle(node)
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) return node
  }
  return null
}

/**
 * Brings the calendar's top edge back into view before it folds: a customer who
 * scrolled down to the last row and taps a day would otherwise watch the strip
 * land above the screen.
 */
function revealTop(element: HTMLElement) {
  const parent = scrollParentOf(element)
  const viewTop = parent ? parent.getBoundingClientRect().top : 0
  if (element.getBoundingClientRect().top < viewTop) element.scrollIntoView({ block: 'start', behavior: 'auto' })
}

/** Where things stood before a fold or unfold, to animate from (FLIP). */
type FoldSnapshot = { cells: Map<string, number>; gridBottom: number }

// Spoken equivalent of the bar: its colour and length say nothing to a screen reader.
const BAR_LABELS: Record<Exclude<AvailabilityLevel, 'none'>, string> = {
  high: 'dużo wolnych terminów',
  medium: 'kilka wolnych terminów',
  low: 'ostatnie wolne terminy',
}

const upperFirst = (s: string) => s.charAt(0).toLocaleUpperCase('pl-PL') + s.slice(1)

export function MonthCalendar({
  days,
  counts,
  date,
  onPickDate,
  mark,
  emptyTappable = false,
  levelOf = availabilityLevel,
  freeLabel,
  collapsed = false,
  onCollapsedChange,
  canCollapse = false,
}: {
  /** The bookable horizon, ordered YYYY-MM-DD. */
  days: string[]
  counts: Record<string, number>
  date: string
  onPickDate: (d: string) => void
  /** A day's promotion badge (#430); the cell shows a dot, the caption names it. */
  mark?: (d: string) => string | null
  /**
   * A day without a free start stays tappable (tables: that is where the empty
   * state and "Powiadom mnie" live). Default: such a day is greyed out.
   */
  emptyTappable?: boolean
  /**
   * How full a day is, from its count. The default reads the count as free starts;
   * a caller whose count means something else (a rental by the day: one item is 0
   * or 1) passes its own reading.
   */
  levelOf?: (count: number | undefined) => AvailabilityLevel
  /**
   * What a screen reader hears on a free day when the count is not a number of free
   * starts (a rental by the day: "wolny termin", vizyto #1186), instead of the bar's
   * "dużo wolnych terminów". Default: the bar's level.
   */
  freeLabel?: string
  /** Whether the month is folded to the week strip of the picked day. Read only with `onCollapsedChange`. */
  collapsed?: boolean
  /**
   * Turns folding on: a day the customer taps in the month folds it, the title of
   * the strip unfolds it. The step keeps the state, so it survives the next step and back.
   */
  onCollapsedChange?: (collapsed: boolean) => void
  /** The open month offers folding from its title: the picked day is one the customer tapped. */
  canCollapse?: boolean
}) {
  const months = useMemo(() => horizonMonths(days), [days])
  const inHorizon = useMemo(() => new Set(days), [days])
  const monthIndexOf = (d: string) => {
    if (!d || !inHorizon.has(d)) return -1
    const m = monthOf(d)
    return months.findIndex((x) => x.year === m.year && x.month === m.month)
  }
  // Opens on the month of the date already picked, so coming back to the step does
  // not paint the first month and then jump.
  const [mIdx, setMIdx] = useState(() => Math.max(0, monthIndexOf(date)))

  // The grid's generation: a new one (a remount with its fade-in) only when the open
  // month pages, never across a fold or a tap in the strip, whose days must keep
  // their elements (vizyto #1189).
  const [gridGen, setGridGen] = useState(0)
  const isWeekRef = useRef(false)

  // The shown month follows a date set from outside (the "najbliższy wolny termin"
  // jump, the first free day a rental picks), never the other way round.
  useEffect(() => {
    const i = monthIndexOf(date)
    if (i < 0) return
    if (i !== mIdx && !isWeekRef.current) setGridGen((g) => g + 1)
    setMIdx(i)
  }, [date, inHorizon, months])

  const idx = Math.min(mIdx, Math.max(0, months.length - 1))
  const shown = months[idx]

  // ---- The week strip (vizyto #1189).
  const foldable = !!onCollapsedChange
  const isWeek = foldable && collapsed && !!date
  isWeekRef.current = isWeek
  // The latest date, for a fold that resumes after its fade.
  const dateRef = useRef(date)
  dateRef.current = date
  const [storedWeek, setStoredWeek] = useState(() => weekStartOf(date || days[0] || ymd(new Date())))
  // Follow the fold in the same render, so the first folded frame already shows the
  // right week: entering the strip shows the picked day's week, a pick outside the
  // shown week (the "najbliższy wolny termin" jump) moves it, paging keeps it.
  const seen = useRef({ isWeek, date })
  const changed = seen.current.isWeek !== isWeek || seen.current.date !== date
  const weekStart = changed && isWeek && (!seen.current.isWeek || !weekHolds(storedWeek, date))
    ? weekStartOf(date)
    : storedWeek
  useEffect(() => {
    seen.current = { isWeek, date }
    if (weekStart !== storedWeek) setStoredWeek(weekStart)
  })

  const cells = useMemo(
    () => (isWeek ? weekDates(weekStart) : shown ? monthCells(shown.year, shown.month, days[0] ?? '') : []),
    [isWeek, weekStart, shown, days],
  )

  const prevDisabled = isWeek ? !canShiftWeek(weekStart, -1, days) : idx === 0
  const nextDisabled = isWeek ? !canShiftWeek(weekStart, 1, days) : idx >= months.length - 1
  const pageMonth = (to: number) => {
    setMIdx(to)
    setGridGen((g) => g + 1)
  }
  const goPrev = () => (isWeek ? setStoredWeek(shiftWeek(weekStart, -1)) : pageMonth(Math.max(0, idx - 1)))
  const goNext = () => (isWeek ? setStoredWeek(shiftWeek(weekStart, 1)) : pageMonth(Math.min(months.length - 1, idx + 1)))

  // The month that names the strip, kept inside the horizon: a boundary week whose
  // Thursday falls outside it is named after the month the calendar can show.
  const stripAnchor = () => {
    const anchor = weekMonthAnchor(weekStart, date)
    const first = days[0] ?? anchor
    const last = days[days.length - 1] ?? anchor
    return monthOf(anchor < first ? first : anchor > last ? last : anchor)
  }

  const touchX = useRef<number | null>(null)
  const swiped = useRef(false)
  const onTouchStart = (e: TouchEvent) => {
    touchX.current = e.touches[0]?.clientX ?? null
    swiped.current = false
  }
  const onTouchEnd = (e: TouchEvent) => {
    const start = touchX.current
    touchX.current = null
    if (start == null) return
    const dx = (e.changedTouches[0]?.clientX ?? start) - start
    if (Math.abs(dx) < SWIPE_THRESHOLD) return
    // A real swipe: the trailing click on a day must not pick a date.
    swiped.current = true
    if (dx < 0) {
      if (!nextDisabled) goNext()
    } else if (!prevDisabled) {
      goPrev()
    }
  }

  const pickable = (d: string) => inHorizon.has(d) && (emptyTappable || (counts[d] ?? 0) > 0)
  const badgeOf = (d: string) => (pickable(d) ? mark?.(d) ?? null : null)
  const anyBadge = cells.some((d) => !!d && !!badgeOf(d))

  // ---- Folding. Transform and opacity only, run by the browser (WAAPI), and only
  // while it moves; nothing under reduced motion.
  const rootRef = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const snapshotRef = useRef<FoldSnapshot | null>(null)
  const foldingRef = useRef(false)
  // The fade of the days that leave holds `opacity: 0` until they unmount; a day
  // still on screen afterwards (the step kept the month open) gets it back.
  const fadesRef = useRef<Animation[]>([])
  const releaseTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const releaseFades = () => {
    if (releaseTimer.current) clearTimeout(releaseTimer.current)
    releaseTimer.current = null
    fadesRef.current.forEach((a) => a.cancel())
    fadesRef.current = []
  }
  useEffect(() => releaseFades, [])

  const takeSnapshot = () => {
    const grid = gridRef.current
    if (!grid || reducedMotion() || typeof grid.animate !== 'function') return
    const tops = new Map<string, number>()
    grid.querySelectorAll<HTMLElement>('[data-date]').forEach((el) => tops.set(el.dataset.date!, el.getBoundingClientRect().top))
    snapshotRef.current = { cells: tops, gridBottom: grid.getBoundingClientRect().bottom }
  }

  // After the folded or unfolded frame is committed, every day that stayed glides
  // from where it was, and what sits under the grid (the hours) follows its bottom.
  useLayoutEffect(() => {
    const from = snapshotRef.current
    snapshotRef.current = null
    releaseFades()
    const grid = gridRef.current
    const root = rootRef.current
    if (!from || !grid || !root || reducedMotion()) return
    const timing = { duration: DUR_IN, easing: EASE_OUT }
    const glide = (el: Element, dy: number) => {
      if (Math.abs(dy) > 0.5) el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0px)' }], timing)
    }
    grid.querySelectorAll<HTMLElement>('[data-date]').forEach((el) => {
      const was = from.cells.get(el.dataset.date!)
      if (was !== undefined) glide(el, was - el.getBoundingClientRect().top)
    })
    const dy = from.gridBottom - grid.getBoundingClientRect().bottom
    for (let el = grid.nextElementSibling; el; el = el.nextElementSibling) glide(el, dy)
    for (let el = root.nextElementSibling; el; el = el.nextElementSibling) glide(el, dy)
  }, [isWeek])

  const fold = async (d: string) => {
    const grid = gridRef.current
    const root = rootRef.current
    if (foldingRef.current) return
    foldingRef.current = true
    releaseFades()
    // A day fading out is still under the finger: no tap lands on it until the fold commits.
    if (grid) grid.style.pointerEvents = 'none'
    try {
      if (root) revealTop(root)
      // The days that leave fade where they stand first; the week that stays then rises.
      const target = weekStartOf(d)
      const leaving = grid && !reducedMotion() && typeof grid.animate === 'function'
        ? Array.from(grid.querySelectorAll<HTMLElement>('[data-date]')).filter((el) => !weekHolds(target, el.dataset.date!))
        : []
      fadesRef.current = leaving.map((el) =>
        el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: DUR_OUT, easing: EASE_OUT, fill: 'forwards' }))
      await Promise.all(fadesRef.current.map((a) => a.finished.catch(() => undefined)))
      // The day changed or was cleared during the fade (a reset of the specialist,
      // Wstecz): fold nothing, so a day the flow picks later opens in the month.
      if (dateRef.current !== d) {
        releaseFades()
        return
      }
      takeSnapshot()
      onCollapsedChange?.(true)
      // Normally the folded commit releases them; this covers a step that stayed open.
      releaseTimer.current = setTimeout(releaseFades, 400)
    } finally {
      if (grid) grid.style.pointerEvents = ''
      foldingRef.current = false
    }
  }

  const unfold = () => {
    // The month opens where the strip was: the month of the picked day, else of the week's Thursday.
    const anchor = stripAnchor()
    const i = months.findIndex((m) => m.year === anchor.year && m.month === anchor.month)
    if (i >= 0) setMIdx(i)
    takeSnapshot()
    onCollapsedChange?.(false)
  }

  const pick = (d: string) => {
    onPickDate(d)
    if (foldable && !isWeek) void fold(d)
  }

  const titleAction: 'fold' | 'unfold' | null = foldable && date && (isWeek || canCollapse) ? (isWeek ? 'unfold' : 'fold') : null
  const titleMonth = isWeek ? stripAnchor() : shown
  const title = titleMonth ? monthTitle(titleMonth.year, titleMonth.month) : ''
  const gridId = useId()
  // What a page of the arrows says to a screen reader: the month, or in the strip the
  // week ("30 listopada - 6 grudnia"). A live region of its own, off the title button.
  const dayAndMonth = (d: string) => new Date(d + 'T00:00:00').toLocaleDateString('pl-PL', { day: 'numeric', month: 'long' })
  const pageSpoken = isWeek ? `${dayAndMonth(weekStart)} - ${dayAndMonth(weekDates(weekStart)[6]!)}` : title

  if (!shown) return null
  return (
    <div class="vz-mon" ref={rootRef}>
      <span class="vz-sr" aria-live="polite">{pageSpoken}</span>
      <div class="vz-mon-head">
        <div class="vz-mon-title">
          {titleAction ? (
            <button
              type="button"
              class="vz-mon-toggle"
              onClick={titleAction === 'unfold' ? unfold : () => void fold(date)}
              aria-expanded={titleAction === 'fold' ? 'true' : 'false'}
              aria-controls={gridId}
              aria-label={`${title}. Kalendarz`}
            >
              <span>{title}</span>
              <ChevronDown size={16} class={`vz-mon-cv${titleAction === 'fold' ? ' up' : ''}`} />
            </button>
          ) : title}
        </div>
        <button class="vz-mon-nav" onClick={goPrev} disabled={prevDisabled} aria-label={isWeek ? 'Poprzedni tydzień' : 'Poprzedni miesiąc'} type="button"><ChevronLeft size={18} /></button>
        <button class="vz-mon-nav" onClick={goNext} disabled={nextDisabled} aria-label={isWeek ? 'Następny tydzień' : 'Następny miesiąc'} type="button"><ChevronRight size={18} /></button>
      </div>
      <div class="vz-mon-dow" aria-hidden="true">
        {DOW.map((d) => <span>{d}</span>)}
      </div>
      <div class="vz-mon-grid vz-fade-in" id={gridId} ref={gridRef} key={gridGen} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        {cells.map((d, i) => {
          if (!d) return <span key={`blank-${i}`} aria-hidden="true" />
          const ok = pickable(d)
          const level = levelOf(counts[d])
          const badge = badgeOf(d)
          const active = d === date
          // A greyed-out day of the horizon has nothing free (vizyto #1186): the grey alone
          // says nothing to a screen reader. Days outside the horizon stay unnamed.
          const availability = ok
            ? (level !== 'none' ? `, ${freeLabel ?? BAR_LABELS[level]}` : '')
            : inHorizon.has(d) ? ', brak wolnych terminów' : ''
          const spoken = `${upperFirst(fullDate(d))}${availability}${badge ? `, promocja ${badge}` : ''}`
          return (
            <button
              key={d}
              data-date={d}
              // A strip paged to a new week brings its days in with a fade.
              class={`vz-mday${active ? ' active' : ''}${foldable ? ' vz-mday-in' : ''}`}
              disabled={!ok}
              aria-pressed={active ? 'true' : 'false'}
              aria-label={spoken}
              onClick={() => {
                if (swiped.current) { swiped.current = false; return }
                pick(d)
              }}
              type="button"
            >
              {dayNum(d)}
              <span class="vz-mday-bar">{ok && level !== 'none' && <i class={level} />}</span>
              {badge && <span class="vz-mday-promo" aria-hidden="true" />}
            </button>
          )
        })}
      </div>
      {anyBadge && (
        <div class="vz-promo-caption"><span class="vz-promo-dot" aria-hidden="true" /> Dni z promocją</div>
      )}
    </div>
  )
}

/**
 * Which day the hours below belong to, and how many of them are free. The month
 * calendar shows no weekday next to the picked day, so the list names it.
 */
export function DayHeading({ date, count, sticky = false }: { date: string; count: number; sticky?: boolean }) {
  return (
    <div class={`vz-dayhead${sticky ? ' stick' : ''}`}>
      <span class="vz-dayhead-t">{upperFirst(fullDate(date))}</span>
      <span class="vz-dayhead-n">Wolne terminy: {count}</span>
    </div>
  )
}
