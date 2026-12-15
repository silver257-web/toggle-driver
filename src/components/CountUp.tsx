import { useEffect, useRef, useState } from 'react'

/* CountUp — a number that counts up from 0 to its final value, then
   keeps ticking +1 at random intervals, like a live network.

   - Starts only when the number scrolls into view (IntersectionObserver),
     so a band below the fold doesn't finish counting before anyone sees it.
   - Ease-out over ~1.9s, comma-formatted throughout (128,500 — never
     a bare 128500), with the $ prefix on money figures.
   - After the count-up finishes, a setTimeout chain (not setInterval,
     so the gaps stay random) adds +1 every ~5–15s, on its own timer per
     instance, so counters don't all jump together.
   - Reduced motion: final value immediately, no count-up, no ticking.
   - All timers / observers / animation frames are cleared on unmount. */

const DURATION_MS = 1900
const TICK_MIN_MS = 5000
const TICK_MAX_MS = 15000

function easeOutCubic(t: number) {
  return 1 - Math.pow(1 - t, 3)
}

function format(value: number, money: boolean) {
  return (money ? '$' : '') + Math.floor(value).toLocaleString('en-US')
}

export default function CountUp({
  value,
  money = false,
}: {
  value: number
  money?: boolean
}) {
  const [display, setDisplay] = useState(0)
  const ref = useRef<HTMLSpanElement>(null)
  const startedRef = useRef(false)

  useEffect(() => {
    const el = ref.current
    if (!el) return

    // Reduced motion: show the final value straight away.
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setDisplay(value)
      return
    }

    let raf = 0
    let timeout = 0
    let stopped = false

    // Random +1 ticks, chained so each gap is re-randomised.
    const startTicking = () => {
      const schedule = () => {
        timeout = window.setTimeout(() => {
          if (stopped) return
          setDisplay((d) => d + 1)
          schedule()
        }, TICK_MIN_MS + Math.random() * (TICK_MAX_MS - TICK_MIN_MS))
      }
      schedule()
    }

    const startCountUp = () => {
      const t0 = performance.now()
      const step = (now: number) => {
        if (stopped) return
        const t = Math.min(1, (now - t0) / DURATION_MS)
        setDisplay(Math.floor(easeOutCubic(t) * value))
        if (t < 1) {
          raf = requestAnimationFrame(step)
        } else {
          setDisplay(value)
          startTicking()
        }
      }
      raf = requestAnimationFrame(step)
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && !startedRef.current) {
          startedRef.current = true
          observer.disconnect()
          startCountUp()
        }
      },
      { threshold: 0.4 },
    )
    observer.observe(el)

    return () => {
      stopped = true
      observer.disconnect()
      cancelAnimationFrame(raf)
      clearTimeout(timeout)
    }
  }, [value])

  return (
    <span ref={ref} className="counter-value">
      {format(display, money)}
    </span>
  )
}
