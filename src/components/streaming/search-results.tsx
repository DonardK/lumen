import { formatBytes } from '@/lib/format'
import type { SearchHit } from '@/types'

type SearchResultsProps = {
  hits: SearchHit[]
  message: string
  onPick: (id: string) => void
  onClose: () => void
}

export function SearchResults({ hits, message, onPick, onClose }: SearchResultsProps) {
  return (
    <div className="glass flex max-h-80 flex-col gap-2 overflow-auto rounded-3xl p-3">
      <div className="flex items-center justify-between gap-3 px-2 pt-1">
        <p className="font-mono text-xs uppercase tracking-widest text-primary">Prowlarr</p>
        <button
          type="button"
          onClick={onClose}
          className="rounded-full px-2 py-1 text-sm text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
        >
          Close
        </button>
      </div>
      {message ? <p className="px-2 text-sm text-muted-foreground">{message}</p> : null}
      <ul className="flex flex-col gap-1">
        {hits.map((hit) => (
          <li key={hit.id}>
            <button
              type="button"
              onClick={() => onPick(hit.id)}
              className="flex w-full flex-col gap-1 rounded-2xl px-3 py-2 text-left hover:bg-foreground/10"
            >
              <span className="truncate font-medium">{hit.title}</span>
              <span className="font-mono text-xs text-muted-foreground">
                {[
                  hit.indexer,
                  hit.seeders > 0 ? `${hit.seeders} seeds` : '',
                  hit.size > 0 ? formatBytes(hit.size) : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
