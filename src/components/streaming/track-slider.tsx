import { useRef, useState, type PointerEvent } from 'react'
import { cn } from '@/lib/utils'

type TrackSliderProps = {
  label: string
  value: number
  max: number
  step?: number
  buffered?: number
  valueText?: string
  formatHoverValue?: (value: number) => string
  onChange: (value: number) => void
  className?: string
}

/**
 * Visual track driven by a transparent native range input on top,
 * so keyboard and screen reader support comes for free.
 */
export function TrackSlider({
  label,
  value,
  max,
  step = 0.1,
  buffered,
  valueText,
  formatHoverValue,
  onChange,
  className,
}: TrackSliderProps) {
  const trackRef = useRef<HTMLDivElement>(null)
  const [hoverState, setHoverState] = useState<{ pct: number; value: number } | null>(null)
  const safeMax = max > 0 ? max : 1
  const progress = Math.min(100, (value / safeMax) * 100)
  const bufferedPct =
    buffered === undefined ? 0 : Math.min(100, (buffered / safeMax) * 100)

  function updateHover(event: PointerEvent<HTMLDivElement>) {
    if (!formatHoverValue) return
    const rect = trackRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0) return
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
    const raw = ratio * safeMax
    const snapped =
      step > 0 ? Math.min(safeMax, Math.max(0, Math.round(raw / step) * step)) : raw
    setHoverState({ pct: ratio * 100, value: snapped })
  }

  return (
    <div
      ref={trackRef}
      onPointerMove={updateHover}
      onPointerLeave={() => setHoverState(null)}
      onPointerCancel={() => setHoverState(null)}
      onPointerUp={(event) => {
        if (event.pointerType !== 'mouse') setHoverState(null)
      }}
      className={cn('group/track relative flex h-4 items-center', className)}
    >
      {hoverState !== null && formatHoverValue && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute bottom-full mb-2 -translate-x-1/2 rounded-md border border-glass-border bg-background/90 px-2 py-0.5 font-mono text-xs tabular-nums text-foreground shadow-md backdrop-blur-md"
          style={{
            left: `clamp(1.75rem, ${hoverState.pct}%, calc(100% - 1.75rem))`,
          }}
        >
          {formatHoverValue(hoverState.value)}
        </div>
      )}
      <div className="relative h-1 w-full overflow-hidden rounded-full bg-foreground/20 transition-[height] group-hover/track:h-1.5 group-has-focus-visible/track:h-1.5">
        {buffered !== undefined && (
          <div
            className="absolute inset-y-0 left-0 rounded-full bg-foreground/25"
            style={{ width: `${bufferedPct}%` }}
          />
        )}
        {hoverState !== null && formatHoverValue && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-0 rounded-full bg-foreground/30"
            style={{ width: `${hoverState.pct}%` }}
          />
        )}
        <div
          className="absolute inset-y-0 left-0 rounded-full bg-primary"
          style={{ width: `${progress}%` }}
        />
      </div>
      {hoverState !== null && formatHoverValue && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 h-2.5 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground/80"
          style={{ left: `${hoverState.pct}%` }}
        />
      )}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute size-3 -translate-x-1/2 scale-0 rounded-full bg-primary shadow-lg transition-transform group-hover/track:scale-100 group-has-focus-visible/track:scale-100"
        style={{ left: `${progress}%` }}
      />
      <input
        type="range"
        aria-label={label}
        aria-valuetext={valueText}
        min={0}
        max={safeMax}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="absolute inset-0 m-0 h-full w-full cursor-pointer appearance-none p-0 opacity-0 [&::-moz-range-thumb]:size-0 [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:appearance-none [&::-webkit-slider-thumb]:size-0 [&::-webkit-slider-thumb]:appearance-none"
      />
    </div>
  )
}
