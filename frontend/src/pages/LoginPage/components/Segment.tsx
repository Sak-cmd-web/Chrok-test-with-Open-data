interface SegmentProps<T extends string> {
  value: T;
  label: string;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}

/** The two-option pill switch (email / phone). */
export function Segment<T extends string>({ value, label, options, onChange }: SegmentProps<T>) {
  return (
    <div className="segment" data-active={value} role="group" aria-label={label}>
      <span className="segment-glider" aria-hidden="true" />
      {options.map((option) => (
        <button key={option.value} type="button" aria-pressed={option.value === value} onClick={() => onChange(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}
