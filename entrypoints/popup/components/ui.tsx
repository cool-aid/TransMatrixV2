import type { ComponentChildren } from 'preact';

export const SelectChevron = ({ className = 'select-chevron', size = 14, strokeWidth = 1.6 }: { className?: string; size?: number; strokeWidth?: number }) => (
  <svg class={className} width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M4.5 6.25L8 9.75l3.5-3.5" stroke="currentColor" stroke-width={strokeWidth} stroke-linecap="round" stroke-linejoin="round" />
  </svg>
);

export function SelectField({ id, value, disabled, ariaDescribedBy, onChange, children }: {
  id: string; value: string; disabled?: boolean; ariaDescribedBy?: string; onChange: (value: string) => void; children: ComponentChildren;
}) {
  return (
    <div class="select-wrap">
      <select id={id} class="select-input" value={value} disabled={disabled} aria-describedby={ariaDescribedBy} onChange={(e) => onChange((e.currentTarget as HTMLSelectElement).value)}>
        {children}
      </select>
      <SelectChevron />
    </div>
  );
}
