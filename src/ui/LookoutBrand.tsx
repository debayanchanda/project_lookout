export function LookoutMark({
  size = 32,
  tiled = false,
  className = '',
}: {
  size?: number;
  tiled?: boolean;
  className?: string;
}) {
  return (
    <img
      src={tiled ? '/brand/lookout-icon.png' : '/brand/lookout-mark.png'}
      alt=""
      width={size}
      height={size}
      className={`shrink-0 ${className}`}
    />
  );
}

export function LookoutWordmark({ width = 94 }: { width?: number }) {
  return (
    <img
      src="/brand/lookout-wordmark.png"
      alt="Lookout"
      width={width}
      height={Math.round(width * 60 / 287)}
      className="shrink-0"
    />
  );
}
