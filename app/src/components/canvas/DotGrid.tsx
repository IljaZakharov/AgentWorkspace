export function DotGrid() {
  return (
    <svg className="dot-grid" data-testid="dot-grid" aria-hidden="true" preserveAspectRatio="xMinYMin slice">
      <defs>
        <pattern id="dot-grid" width="18" height="18" patternUnits="userSpaceOnUse">
          <circle cx="1" cy="1" r="1" fill="rgba(255,255,255,0.62)" />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="url(#dot-grid)" />
    </svg>
  );
}
