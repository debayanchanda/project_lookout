import { MapPin } from 'lucide-react';
import type { Zone } from '@contract/types';

const TYPE_TEXT: Record<string, string> = {
  normal: 'area', bed: 'bed', sofa: 'sofa', exit: 'doorway', ignore: 'ignored',
};

/**
 * The home's drawn areas as chips. Clicking one adds its exact name to the rule text,
 * so rules refer to areas the camera actually knows ("the bathroom door").
 */
export function AreaChips({ zones, onPick, className = '' }: {
  zones: Zone[];
  onPick: (name: string) => void;
  className?: string;
}) {
  const usable = zones.filter(z => z.type !== 'ignore');
  if (usable.length === 0) {
    return (
      <p className={`text-xs text-[#525D70] ${className}`}>
        No areas drawn yet. Draw boxes such as “bathroom door” or “kitchen” to use them in rules.
      </p>
    );
  }
  return (
    <div className={className}>
      <p className="text-xs font-medium text-[#525D70]">Your areas (click to add to the rule):</p>
      <div className="mt-1.5 flex flex-wrap gap-1.5" role="list" aria-label="Drawn areas">
        {usable.map(z => (
          <button
            key={z.id}
            type="button"
            role="listitem"
            onClick={() => onPick(z.name)}
            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-[#E5E1D8] bg-white px-2.5 text-xs font-medium text-[#171C26] hover:border-[#0F766E]/50 hover:bg-[#E6F4F1]/60"
          >
            <MapPin className="h-3 w-3 shrink-0 text-[#0F766E]" aria-hidden="true" />
            <span>{z.name}</span>
            <span className="text-[10px] text-[#525D70]">{TYPE_TEXT[z.type] ?? z.type}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
